import { sql } from 'drizzle-orm';
import { rowsOf } from '../src/db/rows';
import { runWithTenant } from '../src/db/tenant-scope';
import { DB, type Db } from '../src/db/types';
import { EVENT_LOG, type EventLog } from '../src/modules/decisions/event-log';
import { InMemoryRateLimiter } from '../src/modules/limits/rate-limiter';
import { PeopleService } from '../src/modules/people/people.service';
import { httpCall, useApi } from './api-harness';
import { passkeyDevice, type Twist } from './passkey-device';

// People who sign in to the dashboard as themselves, with a passkey
// (docs/adr/0040). A test device makes a real key pair and signs real
// answers, so every check here is the API's own.

const ORIGIN = 'http://localhost:3210';
const RP = 'localhost';

const h = useApi({ edition: () => null, env: { DASHBOARD_URL: ORIGIN } });

type Method = 'GET' | 'POST' | 'PUT';
const call = (
  method: Method,
  path: string,
  options: { key?: string; body?: unknown; dashboard?: boolean } = {},
) =>
  httpCall(h.baseUrl, method, path, {
    key: options.key,
    body: options.body,
    headers: options.dashboard ? { 'x-riskbound-client': 'dashboard' } : undefined,
  });
const asAdmin = (method: Method, path: string, body?: unknown) =>
  call(method, path, { key: h.adminKey, body });
const events = async (type: string) =>
  rowsOf<{ payload: Record<string, unknown> }>(
    await h.db.execute(sql`select payload from events where type = ${type} order by seq`),
  );

let n = 0;
// Adds a person and returns them with the token of their link.
async function addPerson(role: 'viewer' | 'approver' | 'admin', name = 'Ada Admin') {
  n += 1;
  const email = `${role}${n}@example.com`;
  const res = await asAdmin('POST', '/v1/people', { email, name, role });
  expect(res.status).toBe(201);
  const url: string = res.body.link.url;
  expect(url.startsWith(`${ORIGIN}/join/rbj_`)).toBe(true);
  return { id: res.body.person.id as string, email, name, link: url.split('/join/')[1]! };
}

// Uses a link: the device makes a passkey and the person is signed in.
async function join(link: string, twist: Twist = {}) {
  const device = passkeyDevice(RP, ORIGIN);
  const options = await call('POST', '/v1/people/links/passkey-options', {
    body: { link_token: link },
  });
  // A link that no longer works is refused here already.
  if (options.status !== 200) return { device, res: options };
  const res = await call('POST', '/v1/people/links/passkeys', {
    body: {
      link_token: link,
      response: device.create(options.body, twist),
      label: 'Test device',
    },
  });
  return { device, res };
}

async function signIn(device: ReturnType<typeof passkeyDevice>, twist: Twist = {}) {
  const options = await call('POST', '/v1/people/sign-in/options');
  expect(options.status).toBe(200);
  return call('POST', '/v1/people/sign-in', {
    body: { response: device.get(options.body, twist) },
  });
}

// A person with a passkey, signed in.
async function person(role: 'viewer' | 'approver' | 'admin', name?: string) {
  const added = await addPerson(role, name);
  const { device, res } = await join(added.link);
  expect(res.status).toBe(200);
  return { ...added, device, token: res.body.token as string };
}

describe('adding a person', () => {
  it('is for an admin, and gives a link once', async () => {
    const body = { email: 'x@example.com', name: 'X', role: 'viewer' };
    expect((await call('POST', '/v1/people', { body })).status).toBe(401);
    expect((await call('POST', '/v1/people', { key: h.agentKey, body })).status).toBe(
      403,
    );
    const added = await addPerson('viewer', 'Vera Viewer');
    const list = await asAdmin('GET', '/v1/people');
    const row = list.body.people.find((p: { id: string }) => p.id === added.id);
    expect(row).toMatchObject({
      email: added.email,
      name: 'Vera Viewer',
      role: 'viewer',
      passkeys: [],
      linkWaiting: true,
    });
    // The list never shows a link.
    expect(JSON.stringify(list.body)).not.toContain('rbj_');
    const [event] = (await events('person.added')).slice(-1);
    expect(event!.payload).toMatchObject({ email: added.email, role: 'viewer' });
  });

  it('refuses the same address twice, a bad role and a name with a link in it', async () => {
    const added = await addPerson('viewer');
    const again = await asAdmin('POST', '/v1/people', {
      email: added.email.toUpperCase(),
      name: 'Again',
      role: 'viewer',
    });
    expect(again.status).toBe(409);
    expect(
      (await asAdmin('POST', '/v1/people', { email: 'a@b.co', name: 'A', role: 'owner' }))
        .status,
    ).toBe(400);
    expect(
      (
        await asAdmin('POST', '/v1/people', {
          email: 'a@b.co',
          name: 'see https://evil.example',
          role: 'viewer',
        })
      ).status,
    ).toBe(400);
  });
});

describe('a link', () => {
  it('says who it is for, adds a passkey once and signs the person in', async () => {
    const added = await addPerson('admin', 'Ada Admin');
    const look = await call('POST', '/v1/people/links/look', {
      body: { link_token: added.link },
    });
    expect(look.status).toBe(200);
    expect(look.body).toMatchObject({
      email: added.email,
      name: 'Ada Admin',
      organisation: 'API test',
    });

    const { res } = await join(added.link);
    expect(res.status).toBe(200);
    expect(res.body.person).toEqual({
      email: added.email,
      name: 'Ada Admin',
      role: 'admin',
    });
    expect(res.body.token.startsWith('rb_person_')).toBe(true);

    // The session works as the person, and what they change names them.
    const rule = await call('PUT', '/v1/tools/rule', {
      key: res.body.token,
      body: { approved_only: false, actor: 'somebody else' },
    });
    expect(rule.status).toBe(200);
    const me = await call('GET', '/v1/people/me', { key: res.body.token });
    expect(me.body.person.passkeys).toHaveLength(1);
    expect(me.body.person.passkeys[0].label).toBe('Test device');

    // The link is used up.
    const second = await join(added.link);
    expect(second.res.status).toBe(410);
    expect(
      (await call('POST', '/v1/people/links/look', { body: { link_token: added.link } }))
        .status,
    ).toBe(410);
    // Only the hash of a link is kept.
    const stored = rowsOf<{ token_hash: string }>(
      await h.db.execute(sql`select token_hash from person_tokens`),
    );
    expect(stored.some((r) => r.token_hash.includes(added.link))).toBe(false);
  });

  it('does not work for an unknown link, another site, or a device that did not check the person', async () => {
    expect(
      (
        await call('POST', '/v1/people/links/look', {
          body: { link_token: `rbj_${'a'.repeat(43)}` },
        })
      ).status,
    ).toBe(404);
    const added = await addPerson('viewer');
    expect((await join(added.link, { origin: 'https://evil.example' })).res.status).toBe(
      401,
    );
    expect((await join(added.link, { rpId: 'evil.example' })).res.status).toBe(401);
    expect((await join(added.link, { noUserCheck: true })).res.status).toBe(401);
    // None of those used the link up.
    expect((await join(added.link)).res.status).toBe(200);
  });

  it('is tied to its challenge: one made for another link does not work', async () => {
    const a = await addPerson('viewer');
    const b = await addPerson('admin');
    const device = passkeyDevice(RP, ORIGIN);
    const forA = await call('POST', '/v1/people/links/passkey-options', {
      body: { link_token: a.link },
    });
    const res = await call('POST', '/v1/people/links/passkeys', {
      body: { link_token: b.link, response: device.create(forA.body) },
    });
    expect(res.status).toBe(401);
  });

  it('stops working when a new one is made, and when the person is removed', async () => {
    const added = await addPerson('viewer');
    const fresh = await asAdmin('POST', `/v1/people/${added.id}/link`, {});
    expect(fresh.status).toBe(200);
    expect((await join(added.link)).res.status).toBe(410);
    const link = (fresh.body.url as string).split('/join/')[1]!;
    expect((await asAdmin('POST', `/v1/people/${added.id}/remove`, {})).status).toBe(204);
    expect(
      (await call('POST', '/v1/people/links/look', { body: { link_token: link } }))
        .status,
    ).not.toBe(200);
    expect(
      (
        await call('POST', '/v1/people/links/passkey-options', {
          body: { link_token: link },
        })
      ).status,
    ).not.toBe(200);
  });
});

describe('signing in', () => {
  it('opens a session for a good passkey, one time for each answer', async () => {
    const p = await person('approver', 'Pat Approver');
    const options = await call('POST', '/v1/people/sign-in/options');
    const answer = p.device.get(options.body);
    const first = await call('POST', '/v1/people/sign-in', {
      body: { response: answer },
    });
    expect(first.status).toBe(200);
    expect(first.body.person).toEqual({
      email: p.email,
      name: 'Pat Approver',
      role: 'approver',
    });
    const again = await call('POST', '/v1/people/sign-in', {
      body: { response: answer },
    });
    expect(again.status).toBe(401);
    const [event] = (await events('person.signed_in')).slice(-1);
    expect(event!.payload).toMatchObject({ email: p.email, role: 'approver' });
    // Only the hash of the session is kept.
    const sessions = rowsOf<{ token_hash: string }>(
      await h.db.execute(sql`select token_hash from person_sessions`),
    );
    expect(sessions.some((s) => first.body.token.includes(s.token_hash))).toBe(false);
  });

  it('keeps every wrong answer out', async () => {
    const p = await person('viewer');
    expect((await signIn(p.device, { badSignature: true })).status).toBe(401);
    expect((await signIn(p.device, { origin: 'https://evil.example' })).status).toBe(401);
    expect((await signIn(p.device, { rpId: 'evil.example' })).status).toBe(401);
    expect((await signIn(p.device, { noUserCheck: true })).status).toBe(401);
    // A passkey nobody added.
    expect((await signIn(passkeyDevice(RP, ORIGIN))).status).toBe(401);
    // A challenge we did not make.
    const made = await call('POST', '/v1/people/sign-in', {
      body: { response: p.device.get({ challenge: 'A'.repeat(74) }) },
    });
    expect(made.status).toBe(401);
    // A challenge made for adding a passkey.
    const other = await addPerson('viewer');
    const forAdd = await call('POST', '/v1/people/links/passkey-options', {
      body: { link_token: other.link },
    });
    const crossed = await call('POST', '/v1/people/sign-in', {
      body: { response: p.device.get(forAdd.body) },
    });
    expect(crossed.status).toBe(401);
    // And the good one still works.
    expect((await signIn(p.device)).status).toBe(200);
  });

  it('ends at sign-out', async () => {
    const p = await person('viewer');
    expect((await call('GET', '/v1/people/me', { key: p.token })).status).toBe(200);
    expect((await call('POST', '/v1/people/sign-out', { key: p.token })).status).toBe(
      204,
    );
    expect((await call('GET', '/v1/people/me', { key: p.token })).status).toBe(401);
  });
});

describe('roles', () => {
  it('a viewer reads, an approver also answers approvals, an admin changes things', async () => {
    const viewer = await person('viewer');
    const approver = await person('approver');
    const admin = await person('admin');
    const body = { email: 'new@example.com', name: 'New', role: 'viewer' };
    for (const p of [viewer, approver]) {
      expect((await call('GET', '/v1/agents', { key: p.token })).status).toBe(200);
      const res = await call('POST', '/v1/people', { key: p.token, body });
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('role_required');
    }
    expect((await call('POST', '/v1/people', { key: admin.token, body })).status).toBe(
      201,
    );
    // The person who added them is on the record, by name.
    const [event] = (await events('person.added')).slice(-1);
    expect(event!.payload.actor).toBe(`${admin.name} <${admin.email}>`);
  });

  it('a change of role signs the person out, and the next sign-in has the new role', async () => {
    const p = await person('viewer');
    expect(
      (await asAdmin('POST', `/v1/people/${p.id}/role`, { role: 'admin' })).status,
    ).toBe(204);
    expect((await call('GET', '/v1/people/me', { key: p.token })).status).toBe(401);
    const res = await signIn(p.device);
    expect(res.body.person.role).toBe('admin');
    const [event] = (await events('person.role_changed')).slice(-1);
    expect(event!.payload).toMatchObject({ from: 'viewer', to: 'admin' });
  });
});

describe('removing', () => {
  it('a removed person is signed out and their passkey no longer signs in', async () => {
    const p = await person('approver');
    expect((await asAdmin('POST', `/v1/people/${p.id}/remove`, {})).status).toBe(204);
    expect((await call('GET', '/v1/people/me', { key: p.token })).status).toBe(401);
    expect((await signIn(p.device)).status).toBe(401);
    const list = await asAdmin('GET', '/v1/people');
    expect(list.body.people.some((x: { id: string }) => x.id === p.id)).toBe(false);
    // The same address can be added again.
    expect(
      (
        await asAdmin('POST', '/v1/people', {
          email: p.email,
          name: 'Back',
          role: 'viewer',
        })
      ).status,
    ).toBe(201);
  });

  it('a person adds a second passkey and removes one of their own', async () => {
    const p = await person('viewer');
    const second = passkeyDevice(RP, ORIGIN);
    const options = await call('POST', '/v1/people/me/passkey-options', { key: p.token });
    expect(options.status).toBe(200);
    // The device is told which passkeys the person already has.
    expect(options.body.excludeCredentials).toEqual([
      expect.objectContaining({ id: p.device.id }),
    ]);
    const added = await call('POST', '/v1/people/me/passkeys', {
      key: p.token,
      body: { response: second.create(options.body), label: 'Phone' },
    });
    expect(added.status).toBe(200);
    expect((await signIn(second)).status).toBe(200);

    // An admin key has no passkeys of its own.
    expect(
      (await call('POST', '/v1/people/me/passkey-options', { key: h.adminKey })).status,
    ).toBe(403);
    // Another person cannot remove it.
    const other = await person('viewer');
    expect(
      (
        await call('POST', `/v1/people/me/passkeys/${added.body.id}/remove`, {
          key: other.token,
        })
      ).status,
    ).toBe(404);
    const fresh = await signIn(p.device);
    expect(
      (
        await call('POST', `/v1/people/me/passkeys/${added.body.id}/remove`, {
          key: fresh.body.token,
        })
      ).status,
    ).toBe(204);
    expect((await signIn(second)).status).toBe(401);
    expect((await signIn(p.device)).status).toBe(200);
  });
});

describe('people only', () => {
  it('is turned on by a person, and then a key no longer signs in to the dashboard', async () => {
    const admin = await person('admin');
    const byKey = await asAdmin('PUT', '/v1/people/rule', { on: true });
    expect(byKey.status).toBe(403);
    expect(byKey.body.code).toBe('not_a_person');
    // Off, a key works from the dashboard.
    expect(
      (await call('GET', '/v1/agents', { key: h.adminKey, dashboard: true })).status,
    ).toBe(200);

    const on = await call('PUT', '/v1/people/rule', {
      key: admin.token,
      body: { on: true },
    });
    expect(on.status).toBe(200);
    expect(on.body.on).toBe(true);

    const refused = await call('GET', '/v1/agents', { key: h.adminKey, dashboard: true });
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('person_required');
    // A machine with the key keeps working, but cannot make more keys.
    expect((await asAdmin('GET', '/v1/agents')).status).toBe(200);
    const key = await asAdmin('POST', '/v1/keys', { name: 'copy', role: 'admin' });
    expect(key.status).toBe(403);
    expect(key.body.code).toBe('person_required');
    // A person still gets in.
    expect(
      (await call('GET', '/v1/agents', { key: admin.token, dashboard: true })).status,
    ).toBe(200);

    // A key cannot turn it off either. A person can.
    expect((await asAdmin('PUT', '/v1/people/rule', { on: false })).status).toBe(403);

    // The only admins who can sign in stay: the last one cannot be removed,
    // lose the role or lose their last passkey.
    const list = await asAdmin('GET', '/v1/people');
    const others = (
      list.body.people as { id: string; role: string; passkeys: unknown[] }[]
    ).filter((p) => p.role === 'admin' && p.id !== admin.id && p.passkeys.length > 0);
    for (const other of others) {
      expect((await asAdmin('POST', `/v1/people/${other.id}/remove`, {})).status).toBe(
        204,
      );
    }
    const gone = await asAdmin('POST', `/v1/people/${admin.id}/remove`, {});
    expect(gone.status).toBe(409);
    expect(gone.body.code).toBe('last_admin');
    expect(
      (await asAdmin('POST', `/v1/people/${admin.id}/role`, { role: 'viewer' })).body
        .code,
    ).toBe('last_admin');
    const me = await call('GET', '/v1/people/me', { key: admin.token });
    const lastKey = await call(
      'POST',
      `/v1/people/me/passkeys/${me.body.person.passkeys[0].id}/remove`,
      { key: admin.token },
    );
    expect(lastKey.body.code).toBe('last_admin');

    // A key still makes a new link through the API, for an admin who lost
    // every device.
    expect((await asAdmin('POST', `/v1/people/${admin.id}/link`, {})).status).toBe(200);

    const off = await call('PUT', '/v1/people/rule', {
      key: admin.token,
      body: { on: false },
    });
    expect(off.body.on).toBe(false);
    expect(
      (await call('GET', '/v1/agents', { key: h.adminKey, dashboard: true })).status,
    ).toBe(200);
    expect((await events('tenant.people_only_changed')).map((e) => e.payload.on)).toEqual(
      [true, false],
    );
  });
});

describe('on a hosted service', () => {
  it('the link is emailed and nobody else is shown it', async () => {
    const sent: Record<string, string>[] = [];
    const service = new PeopleService({
      db: h.app.get<Db>(DB),
      clock: () => new Date(),
      eventLog: h.app.get<EventLog>(EVENT_LOG),
      limiter: new InMemoryRateLimiter(() => new Date()),
      dashboardUrl: 'https://app.example.com',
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
    const made = await runWithTenant(h.tenantId, () =>
      service.add(
        h.tenantId,
        { email: 'mailed@example.com', name: 'Mia Mailed', role: 'approver' },
        'Ada Admin <ada@example.com>',
      ),
    );
    expect(made.link).toMatchObject({ emailed: true, url: null });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      type: 'person.invited',
      to: 'mailed@example.com',
      name: 'Mia Mailed',
      organisation: 'API test',
      invited_by: 'Ada Admin <ada@example.com>',
    });
    expect(sent[0]!.url).toMatch(/^https:\/\/app\.example\.com\/join\/rbj_/);
  });
});

describe('where the dashboard address is not set', () => {
  const off = useApi({ edition: () => null });

  it('nobody adds a person or signs in with a passkey', async () => {
    const state = await httpCall(off.baseUrl, 'GET', '/v1/people/sign-in');
    expect(state.body).toEqual({
      available: false,
      password: true,
      reset_by_email: false,
    });
    const options = await httpCall(off.baseUrl, 'POST', '/v1/people/sign-in/options');
    expect(options.status).toBe(409);
    expect(options.body.code).toBe('not_set_up');
    const add = await httpCall(off.baseUrl, 'POST', '/v1/people', {
      key: off.adminKey,
      body: { email: 'a@example.com', name: 'A', role: 'admin' },
    });
    expect(add.status).toBe(409);
  });
});
