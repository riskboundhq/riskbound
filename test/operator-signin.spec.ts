import { randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { httpCall, useApi } from './api-harness';

// Sign-in to the operator's console with passkeys (docs/adr/0036). The
// console checks the passkey's signature; these routes keep the passkeys,
// the links, the sessions and the used challenges, and make sure a link and
// a challenge each work once.

const OPERATOR_KEY = 'operator-key-for-tests-0123456789abcdef';
const h = useApi({
  edition: () => null,
  env: { WAITLIST: true, RISKBOUND_OPERATOR_KEY: OPERATOR_KEY },
});

const call = (
  method: 'GET' | 'POST',
  path: string,
  options: { key?: string; body?: unknown } = {},
) => httpCall(h.baseUrl, method, path, options);
const asOperator = (method: 'GET' | 'POST', path: string, body?: unknown) =>
  call(method, path, { key: OPERATOR_KEY, body });

const b64 = (bytes = 32) => randomBytes(bytes).toString('base64url');
const soon = () => new Date(Date.now() + 5 * 60 * 1000).toISOString();
// What the console sends once it has checked a new passkey.
const checked = (extra: Record<string, unknown> = {}) => ({
  once: b64(),
  once_expires_at: soon(),
  credential_id: b64(20),
  public_key: b64(77),
  counter: 0,
  transports: ['internal', 'hybrid'],
  ...extra,
});

async function link(email: string): Promise<string> {
  const res = await asOperator('POST', '/v1/operator/passkey-links', { email });
  expect(res.status).toBe(201);
  expect(res.body.token).toMatch(/^rbp_/);
  return res.body.token;
}

// Adds a passkey through a link, as a person does the first time.
async function enrol(email: string, extra: Record<string, unknown> = {}) {
  const body = checked({ link_token: await link(email), ...extra });
  const res = await asOperator('POST', '/v1/operator/passkeys', body);
  expect(res.status).toBe(201);
  return { sent: body, passkey: res.body.passkey, session: res.body.session };
}

describe('the sign-in routes', () => {
  it('need the operator key, on every route', async () => {
    const id = randomUUID();
    const routes: ['GET' | 'POST', string, unknown?][] = [
      ['POST', '/v1/operator/passkey-links', { email: 'a@example.com' }],
      ['POST', '/v1/operator/passkey-links/look', { token: 'x'.repeat(40) }],
      ['GET', '/v1/operator/passkeys'],
      ['POST', '/v1/operator/passkeys', checked({ link_token: 'x'.repeat(40) })],
      ['POST', '/v1/operator/passkeys/find', { credential_id: b64(20) }],
      ['POST', `/v1/operator/passkeys/${id}/remove`],
      [
        'POST',
        '/v1/operator/sessions',
        { once: b64(), once_expires_at: soon(), passkey_id: id, counter: 1 },
      ],
      ['POST', '/v1/operator/sessions/look', { token: 'x'.repeat(40) }],
      ['POST', '/v1/operator/sessions/end', { token: 'x'.repeat(40) }],
    ];
    for (const [method, path, body] of routes) {
      expect((await call(method, path, { body })).status).toBe(401);
      // A tenant's admin key is not the operator key.
      expect((await call(method, path, { key: h.adminKey, body })).status).toBe(401);
    }
  });
});

describe('a link to add a passkey', () => {
  it('says who it is for, and never stores the token itself', async () => {
    const token = await link('Ada@Example.com');
    const res = await asOperator('POST', '/v1/operator/passkey-links/look', { token });
    expect(res.status).toBe(200);
    expect(res.body.email).toBe('ada@example.com');
    const rows = await h.db.execute(sql`select token_hash from site.operator_tokens`);
    expect(JSON.stringify(rows)).not.toContain(token);
  });

  it('adds a passkey for its own address, once, and signs the person in', async () => {
    const token = await link('bo@example.com');
    const first = await asOperator(
      'POST',
      '/v1/operator/passkeys',
      checked({ link_token: token, label: 'Laptop' }),
    );
    expect(first.status).toBe(201);
    expect(first.body.passkey.email).toBe('bo@example.com');
    expect(first.body.session.token).toMatch(/^rbs_/);

    const who = await asOperator('POST', '/v1/operator/sessions/look', {
      token: first.body.session.token,
    });
    expect(who.status).toBe(200);
    expect(who.body).toMatchObject({
      email: 'bo@example.com',
      passkey_id: first.body.passkey.id,
    });

    // The link is used up: a second passkey cannot ride on it.
    const again = await asOperator(
      'POST',
      '/v1/operator/passkeys',
      checked({ link_token: token }),
    );
    expect(again.status).toBe(410);
    expect(
      (await asOperator('POST', '/v1/operator/passkey-links/look', { token })).status,
    ).toBe(410);
  });

  it('adds one passkey when two requests use the link at once', async () => {
    const token = await link('cy@example.com');
    const both = await Promise.all([
      asOperator('POST', '/v1/operator/passkeys', checked({ link_token: token })),
      asOperator('POST', '/v1/operator/passkeys', checked({ link_token: token })),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 410]);
  });

  it('does not work once it has run out, and a made-up one never does', async () => {
    const token = await link('di@example.com');
    await h.db.execute(sql`update site.operator_tokens
      set expires_at = now() - interval '1 minute'
      where kind = 'link' and email = 'di@example.com'`);
    expect(
      (await asOperator('POST', '/v1/operator/passkey-links/look', { token })).status,
    ).toBe(410);
    expect(
      (await asOperator('POST', '/v1/operator/passkeys', checked({ link_token: token })))
        .status,
    ).toBe(410);
    const madeUp = `rbp_${b64()}`;
    expect(
      (await asOperator('POST', '/v1/operator/passkey-links/look', { token: madeUp }))
        .status,
    ).toBe(404);
    expect(
      (await asOperator('POST', '/v1/operator/passkeys', checked({ link_token: madeUp })))
        .status,
    ).toBe(410);
  });

  it('is not made over and over from the sign-in page for one address', async () => {
    const fromForm = (email: string) =>
      asOperator('POST', '/v1/operator/passkey-links', { email, from_form: true });
    const email = 'ed@example.com';
    for (let i = 0; i < 3; i += 1) expect((await fromForm(email)).status).toBe(201);
    expect((await fromForm(email)).status).toBe(429);
    // Another address is not held back by it.
    expect((await fromForm('fay@example.com')).status).toBe(201);
    // Nor is the operator's own request, which names no form.
    await link(email);
  });
});

describe('a passkey', () => {
  it('is listed without its public key, and found with it by its id', async () => {
    const { sent, passkey } = await enrol('gil@example.com', { label: 'Phone' });
    const listed = (await asOperator('GET', '/v1/operator/passkeys')).body.passkeys;
    const mine = listed.find((p: { id: string }) => p.id === passkey.id);
    expect(mine).toMatchObject({
      email: 'gil@example.com',
      label: 'Phone',
      credential_id: sent.credential_id,
    });
    expect(JSON.stringify(listed)).not.toContain(sent.public_key);

    const found = await asOperator('POST', '/v1/operator/passkeys/find', {
      credential_id: sent.credential_id,
    });
    expect(found.status).toBe(200);
    expect(found.body).toMatchObject({
      id: passkey.id,
      email: 'gil@example.com',
      public_key: sent.public_key,
      counter: 0,
      transports: ['internal', 'hybrid'],
    });
    expect(
      (await asOperator('POST', '/v1/operator/passkeys/find', { credential_id: b64(20) }))
        .status,
    ).toBe(404);
  });

  it('cannot be added twice', async () => {
    const { sent } = await enrol('hal@example.com');
    const res = await asOperator(
      'POST',
      '/v1/operator/passkeys',
      checked({
        link_token: await link('hal@example.com'),
        credential_id: sent.credential_id,
      }),
    );
    expect(res.status).toBe(409);
  });

  it('cannot be added with a challenge that was used before', async () => {
    const { sent } = await enrol('ivy@example.com');
    const res = await asOperator(
      'POST',
      '/v1/operator/passkeys',
      checked({ link_token: await link('ivy@example.com'), once: sent.once }),
    );
    expect(res.status).toBe(401);
  });

  it('can be added by a signed-in person, for themselves, with no link', async () => {
    const { session } = await enrol('jo@example.com');
    const res = await asOperator(
      'POST',
      '/v1/operator/passkeys',
      checked({ session_token: session.token, label: 'Second device' }),
    );
    expect(res.status).toBe(201);
    expect(res.body.passkey.email).toBe('jo@example.com');
    // No new session: they are signed in already.
    expect(res.body.session).toBeNull();

    // Neither a link nor a session, or a session that is not one, adds nothing.
    expect((await asOperator('POST', '/v1/operator/passkeys', checked())).status).toBe(
      400,
    );
    expect(
      (
        await asOperator(
          'POST',
          '/v1/operator/passkeys',
          checked({ session_token: `rbs_${b64()}` }),
        )
      ).status,
    ).toBe(401);
  });
});

describe('signing in', () => {
  const signIn = (passkeyId: string, extra: Record<string, unknown> = {}) =>
    asOperator('POST', '/v1/operator/sessions', {
      once: b64(),
      once_expires_at: soon(),
      passkey_id: passkeyId,
      counter: 1,
      ...extra,
    });

  it('starts a session and records the use', async () => {
    const { sent, passkey } = await enrol('kit@example.com');
    const res = await signIn(passkey.id, { counter: 7 });
    expect(res.status).toBe(201);
    expect(res.body.email).toBe('kit@example.com');
    const hours = (new Date(res.body.expires_at).getTime() - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(7.9);
    expect(hours).toBeLessThan(8.1);

    const found = await asOperator('POST', '/v1/operator/passkeys/find', {
      credential_id: sent.credential_id,
    });
    expect(found.body.counter).toBe(7);
    const listed = (await asOperator('GET', '/v1/operator/passkeys')).body.passkeys;
    expect(
      listed.find((p: { id: string }) => p.id === passkey.id).last_used_at,
    ).not.toBeNull();
  });

  it('takes one answer one time', async () => {
    const { passkey } = await enrol('lee@example.com');
    const once = b64();
    expect((await signIn(passkey.id, { once })).status).toBe(201);
    expect((await signIn(passkey.id, { once })).status).toBe(401);
  });

  it('starts one session when the same answer arrives twice at once', async () => {
    const { passkey } = await enrol('mo@example.com');
    const once = b64();
    const both = await Promise.all([
      signIn(passkey.id, { once }),
      signIn(passkey.id, { once }),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 401]);
  });

  it('refuses a challenge that has run out, or one that claims to last for hours', async () => {
    const { passkey } = await enrol('nat@example.com');
    const past = new Date(Date.now() - 1000).toISOString();
    expect((await signIn(passkey.id, { once_expires_at: past })).status).toBe(401);
    const far = new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString();
    expect((await signIn(passkey.id, { once_expires_at: far })).status).toBe(400);
  });

  it('refuses a passkey that is not on the list', async () => {
    expect((await signIn(randomUUID())).status).toBe(401);
  });
});

describe('a session', () => {
  it('ends when the person signs out', async () => {
    const { session } = await enrol('oz@example.com');
    const look = () =>
      asOperator('POST', '/v1/operator/sessions/look', { token: session.token });
    expect((await look()).status).toBe(200);
    expect(
      (await asOperator('POST', '/v1/operator/sessions/end', { token: session.token }))
        .status,
    ).toBe(200);
    expect((await look()).status).toBe(401);
  });

  it('ends when it runs out', async () => {
    const { session } = await enrol('pat@example.com');
    await h.db.execute(sql`update site.operator_tokens
      set expires_at = now() - interval '1 minute'
      where kind = 'session' and email = 'pat@example.com'`);
    expect(
      (await asOperator('POST', '/v1/operator/sessions/look', { token: session.token }))
        .status,
    ).toBe(401);
  });

  it('ends when its passkey is removed, and the passkey can no longer sign in', async () => {
    const { passkey, session } = await enrol('quin@example.com');
    const removed = await asOperator(
      'POST',
      `/v1/operator/passkeys/${passkey.id}/remove`,
    );
    expect(removed.status).toBe(200);
    expect(
      (await asOperator('POST', '/v1/operator/sessions/look', { token: session.token }))
        .status,
    ).toBe(401);
    expect(
      (
        await asOperator('POST', '/v1/operator/sessions', {
          once: b64(),
          once_expires_at: soon(),
          passkey_id: passkey.id,
          counter: 1,
        })
      ).status,
    ).toBe(401);
    // Removing it again finds nothing.
    expect(
      (await asOperator('POST', `/v1/operator/passkeys/${passkey.id}/remove`)).status,
    ).toBe(404);
  });

  it('is not a link, and a link is not a session', async () => {
    const token = await link('rae@example.com');
    expect(
      (await asOperator('POST', '/v1/operator/sessions/look', { token })).status,
    ).toBe(401);
    const { session } = await enrol('rae@example.com');
    expect(
      (
        await asOperator('POST', '/v1/operator/passkey-links/look', {
          token: session.token,
        })
      ).status,
    ).toBe(404);
  });

  it('never stores the session token itself', async () => {
    const { session } = await enrol('sol@example.com');
    const rows = await h.db.execute(sql`select token_hash from site.operator_tokens`);
    expect(JSON.stringify(rows)).not.toContain(session.token);
  });
});

describe('with the operator routes off', () => {
  const off = useApi({ edition: () => null });

  it('has none of these routes', async () => {
    const res = await httpCall(off.baseUrl, 'GET', '/v1/operator/passkeys', {
      key: OPERATOR_KEY,
    });
    expect(res.status).toBe(404);
  });
});
