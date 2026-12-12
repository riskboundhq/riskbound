import { sql } from 'drizzle-orm';
import { rowsOf } from '../src/db/rows';
import { DB, type Db } from '../src/db/types';
import { EVENT_LOG, type EventLog } from '../src/modules/decisions/event-log';
import { InMemoryRateLimiter } from '../src/modules/limits/rate-limiter';
import { hashPassword, verifyPassword } from '../src/modules/people/password';
import {
  PASSWORD_HOLD_MINUTES,
  PASSWORD_TRIES,
  PeopleService,
} from '../src/modules/people/people.service';
import { httpCall, useApi } from './api-harness';

// A password beside a passkey (docs/adr/0046): set with a link, used to
// sign in, held after too many wrong tries, and mended by a new link.

const ORIGIN = 'http://localhost:3210';
const OPERATOR_KEY = 'operator-key-for-tests-0123456789abcdef';
const h = useApi({
  edition: () => null,
  env: { DASHBOARD_URL: ORIGIN, WAITLIST: true, RISKBOUND_OPERATOR_KEY: OPERATOR_KEY },
});

type Method = 'GET' | 'POST' | 'PUT';
const call = (
  method: Method,
  path: string,
  options: { key?: string; body?: unknown } = {},
) => httpCall(h.baseUrl, method, path, options);
const asAdmin = (method: Method, path: string, body?: unknown) =>
  call(method, path, { key: h.adminKey, body });
const events = async (type: string) =>
  rowsOf<{ payload: Record<string, unknown> }>(
    await h.db.execute(sql`select payload from events where type = ${type} order by seq`),
  );

const GOOD = 'a long enough phrase';
let n = 0;

async function addPerson(role: 'viewer' | 'approver' | 'admin' = 'approver') {
  n += 1;
  const email = `pw${n}@example.com`;
  const res = await asAdmin('POST', '/v1/people', { email, name: 'Pat Password', role });
  expect(res.status).toBe(201);
  return {
    id: res.body.person.id as string,
    email,
    link: String(res.body.link.url).split('/join/')[1]!,
  };
}

// A person who has set a password with their link.
async function withPassword(role: 'viewer' | 'approver' | 'admin' = 'approver') {
  const added = await addPerson(role);
  const res = await call('POST', '/v1/people/links/password', {
    body: { link_token: added.link, password: GOOD },
  });
  expect(res.status).toBe(200);
  return { ...added, token: res.body.token as string };
}

const signIn = (email: string, password: string) =>
  call('POST', '/v1/people/sign-in/password', { body: { email, password } });

describe('the hash', () => {
  it('checks the right password and no other, and never holds the password', async () => {
    const hash = await hashPassword(GOOD);
    expect(hash.startsWith('scrypt$')).toBe(true);
    expect(hash).not.toContain(GOOD);
    expect(await verifyPassword(GOOD, hash)).toBe(true);
    expect(await verifyPassword(`${GOOD}.`, hash)).toBe(false);
    // Two hashes of one password differ, because each has its own salt.
    expect(await hashPassword(GOOD)).not.toBe(hash);
  });

  it('refuses a stored value it cannot read', async () => {
    expect(await verifyPassword(GOOD, '')).toBe(false);
    expect(await verifyPassword(GOOD, 'plain$text')).toBe(false);
    expect(await verifyPassword(GOOD, 'scrypt$40$8$1$c2FsdA$a2V5')).toBe(false);
  });
});

describe('setting a password with a link', () => {
  it('signs the person in, uses the link up and is recorded', async () => {
    const added = await addPerson('admin');
    const res = await call('POST', '/v1/people/links/password', {
      body: { link_token: added.link, password: GOOD },
    });
    expect(res.status).toBe(200);
    expect(res.body.token).toMatch(/^rb_person_/);
    expect(res.body.person).toMatchObject({ email: added.email, role: 'admin' });
    // The session works where an admin key works.
    expect((await call('GET', '/v1/people', { key: res.body.token })).status).toBe(200);
    // The link does not work a second time.
    const again = await call('POST', '/v1/people/links/password', {
      body: { link_token: added.link, password: GOOD },
    });
    expect(again.status).toBe(410);
    const set = (await events('person.password_set')).at(-1)!;
    expect(set.payload).toMatchObject({ person_id: added.id, how: 'link' });
    expect(JSON.stringify(set.payload)).not.toContain(GOOD);
    const signedIn = (await events('person.signed_in')).at(-1)!;
    expect(signedIn.payload).toMatchObject({ method: 'password', passkey_id: null });
  });

  it('keeps a hash and never the password', async () => {
    const p = await withPassword();
    const [row] = rowsOf<{ password_hash: string }>(
      await h.db.execute(sql`select password_hash from people where id = ${p.id}`),
    );
    expect(row!.password_hash.startsWith('scrypt$')).toBe(true);
    expect(row!.password_hash).not.toContain(GOOD);
    // The list says only that there is one.
    const listed = (await asAdmin('GET', '/v1/people')).body.people.find(
      (x: { id: string }) => x.id === p.id,
    );
    expect(listed.hasPassword).toBe(true);
    expect(JSON.stringify(listed)).not.toContain('scrypt');
  });

  it('refuses a short password, the address as the password, and an unknown link', async () => {
    const added = await addPerson();
    const short = await call('POST', '/v1/people/links/password', {
      body: { link_token: added.link, password: 'short' },
    });
    expect(short.status).toBe(400);
    const same = await call('POST', '/v1/people/links/password', {
      body: { link_token: added.link, password: `  ${added.email.toUpperCase()}` },
    });
    expect(same.status).toBe(400);
    const unknown = await call('POST', '/v1/people/links/password', {
      body: { link_token: `rbj_${'x'.repeat(43)}`, password: GOOD },
    });
    expect(unknown.status).toBe(404);
    // The link is still good after the refusals.
    const ok = await call('POST', '/v1/people/links/password', {
      body: { link_token: added.link, password: GOOD },
    });
    expect(ok.status).toBe(200);
  });
});

describe('signing in with a password', () => {
  it('takes the right password, whatever the case of the address', async () => {
    const p = await withPassword();
    const res = await signIn(p.email.toUpperCase(), GOOD);
    expect(res.status).toBe(200);
    expect(res.body.person.email).toBe(p.email);
    const me = await call('GET', '/v1/people/me', { key: res.body.token });
    expect(me.body.person).toMatchObject({ email: p.email, hasPassword: true });
  });

  it('says the same thing for a wrong password, an unknown address and a person with none', async () => {
    const p = await withPassword();
    const none = await addPerson();
    const wrong = await signIn(p.email, 'not the password at all');
    const unknown = await signIn('nobody-here@example.com', GOOD);
    const without = await signIn(none.email, GOOD);
    for (const res of [wrong, unknown, without]) {
      expect(res.status).toBe(401);
      expect(res.body.message).toBe(wrong.body.message);
    }
  });

  it('is held after too many wrong tries, even for the right password, then let go', async () => {
    const p = await withPassword();
    for (let i = 0; i < PASSWORD_TRIES; i += 1) {
      expect((await signIn(p.email, 'wrong wrong wrong')).status).toBe(401);
    }
    expect((await signIn(p.email, GOOD)).status).toBe(401);
    const held = (await events('person.sign_in_held')).at(-1)!;
    expect(held.payload).toMatchObject({ person_id: p.id, tries: PASSWORD_TRIES });
    // When the hold has run out the right password works, and the count
    // starts again.
    await h.db.execute(
      sql`update people set locked_until = now() - interval '1 minute' where id = ${p.id}`,
    );
    expect((await signIn(p.email, GOOD)).status).toBe(200);
    const [row] = rowsOf<{ failed_sign_ins: number; locked_until: string | null }>(
      await h.db.execute(
        sql`select failed_sign_ins, locked_until from people where id = ${p.id}`,
      ),
    );
    expect(row).toMatchObject({ failed_sign_ins: 0, locked_until: null });
    expect(PASSWORD_HOLD_MINUTES).toBeGreaterThan(0);
  });

  it('does not sign in a person who was removed', async () => {
    const p = await withPassword();
    expect((await asAdmin('POST', `/v1/people/${p.id}/remove`, {})).status).toBe(204);
    expect((await signIn(p.email, GOOD)).status).toBe(401);
  });

  it('signs in to the organisation whose password it is, when two share an address', async () => {
    const p = await withPassword();
    // The same address in another organisation, with another password.
    const [other] = rowsOf<{ id: string }>(
      await h.db.execute(
        sql`insert into tenants (name) values ('Second organisation') returning id`,
      ),
    );
    const second = await hashPassword('another long password');
    await h.db.execute(sql`
      insert into people (tenant_id, email, name, role, created_by, password_hash)
      values (${other!.id}, ${p.email}, 'Pat Elsewhere', 'viewer', 'test', ${second})`);
    const first = await signIn(p.email, GOOD);
    expect(first.body.person.role).toBe('approver');
    const elsewhere = await signIn(p.email, 'another long password');
    expect(elsewhere.status).toBe(200);
    expect(elsewhere.body.person).toMatchObject({
      name: 'Pat Elsewhere',
      role: 'viewer',
    });
  });
});

describe('a signed-in person', () => {
  it('changes their password with the current one, and their other browsers are signed out', async () => {
    const p = await withPassword('admin');
    const other = (await signIn(p.email, GOOD)).body.token as string;
    const wrong = await call('POST', '/v1/people/me/password', {
      key: p.token,
      body: {
        current_password: 'not it not it not it',
        new_password: 'a brand new phrase',
      },
    });
    expect(wrong.status).toBe(403);
    const missing = await call('POST', '/v1/people/me/password', {
      key: p.token,
      body: { new_password: 'a brand new phrase' },
    });
    expect(missing.status).toBe(403);
    const ok = await call('POST', '/v1/people/me/password', {
      key: p.token,
      body: { current_password: GOOD, new_password: 'a brand new phrase' },
    });
    expect(ok.status).toBe(204);
    // This browser stays in, the other is out, the old password is dead.
    expect((await call('GET', '/v1/people', { key: p.token })).status).toBe(200);
    expect((await call('GET', '/v1/people', { key: other })).status).toBe(401);
    expect((await signIn(p.email, GOOD)).status).toBe(401);
    expect((await signIn(p.email, 'a brand new phrase')).status).toBe(200);
  });

  it('an admin key cannot set a password for anyone', async () => {
    const res = await asAdmin('POST', '/v1/people/me/password', { new_password: GOOD });
    expect(res.status).toBe(403);
  });
});

describe('a forgotten password', () => {
  it('answers the same for any address, and sends nothing where no link can be emailed', async () => {
    const p = await withPassword();
    const known = await call('POST', '/v1/people/password/forgot', {
      body: { email: p.email },
    });
    const unknown = await call('POST', '/v1/people/password/forgot', {
      body: { email: 'nobody-here@example.com' },
    });
    expect(known.status).toBe(204);
    expect(unknown.status).toBe(204);
    expect((await call('GET', '/v1/people/sign-in')).body).toMatchObject({
      password: true,
      reset_by_email: false,
    });
  });

  it('on a hosted service a new link is emailed, and it sets a new password', async () => {
    const p = await withPassword();
    const sent: Record<string, string>[] = [];
    const service = new PeopleService({
      db: h.app.get<Db>(DB),
      clock: () => new Date(),
      eventLog: h.app.get<EventLog>(EVENT_LOG),
      limiter: new InMemoryRateLimiter(() => new Date()),
      dashboardUrl: ORIGIN,
      ssoRequired: async () => false,
      receiver: {
        url: 'https://receiver.example/hook',
        secret: 'operator-key',
        fetch: (async (_url: string, init: RequestInit) => {
          sent.push(JSON.parse(String(init.body)));
          return new Response('{}', { status: 200 });
        }) as unknown as typeof fetch,
      },
    });
    await service.forgot({ email: p.email });
    await service.forgot({ email: 'nobody-here@example.com' });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: 'person.password_reset', to: p.email });
    const link = sent[0]!.url!.split('/join/')[1]!;
    const res = await call('POST', '/v1/people/links/password', {
      body: { link_token: link, password: 'the mended password' },
    });
    expect(res.status).toBe(200);
    // The old session and the old password are both gone.
    expect((await call('GET', '/v1/people', { key: p.token })).status).toBe(401);
    expect((await signIn(p.email, GOOD)).status).toBe(401);
    expect((await signIn(p.email, 'the mended password')).status).toBe(200);
    // Asking again and again is capped.
    for (let i = 0; i < 6; i += 1) await service.forgot({ email: p.email });
    expect(sent.length).toBeLessThanOrEqual(3);
  });
});

describe('a new organisation', () => {
  async function invite(email: string) {
    const res = await call('POST', '/v1/operator/invites', {
      key: OPERATOR_KEY,
      body: { email, company: 'Acme' },
    });
    expect(res.status).toBe(201);
    return res.body.token as string;
  }

  it('starts with its maker as the first admin, signed in with a password', async () => {
    const token = await invite('founder@example.com');
    const res = await call('POST', `/v1/invites/${token}/accept`, {
      body: {
        organisation: 'Founders Inc',
        person: { name: 'Fay Founder', password: GOOD },
      },
    });
    expect(res.status).toBe(201);
    expect(res.body.admin_key).toBeTruthy();
    expect(res.body.session.person).toMatchObject({
      email: 'founder@example.com',
      name: 'Fay Founder',
      role: 'admin',
    });
    const back = await signIn('founder@example.com', GOOD);
    expect(back.status).toBe(200);
    const listed = await call('GET', '/v1/people', { key: back.body.token });
    expect(listed.body.people).toHaveLength(1);
  });

  it('is not made at all when the password is refused', async () => {
    const token = await invite('second@example.com');
    const res = await call('POST', `/v1/invites/${token}/accept`, {
      body: {
        organisation: 'Second Inc',
        person: { name: 'Sam Second', password: 'second@example.com' },
      },
    });
    expect(res.status).toBe(400);
    // The invite is still good.
    const ok = await call('POST', `/v1/invites/${token}/accept`, {
      body: { organisation: 'Second Inc' },
    });
    expect(ok.status).toBe(201);
    expect(ok.body.session).toBeNull();
  });
});
