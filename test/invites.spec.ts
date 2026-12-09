import { sql } from 'drizzle-orm';
import { httpCall, useApi } from './api-harness';

// Invites (docs/adr/0023): the operator reads the waitlist and invites a
// signup; the invited person makes their organisation, which creates the
// tenant and its first admin key.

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

async function invite(email: string, company = 'Acme'): Promise<string> {
  const res = await asOperator('POST', '/v1/operator/invites', { email, company });
  expect(res.status).toBe(201);
  expect(res.body.token).toMatch(/^rbi_/);
  return res.body.token;
}

describe('the operator', () => {
  it('needs the operator key: no key, a wrong key and a tenant admin key are refused', async () => {
    expect((await call('GET', '/v1/operator/waitlist')).status).toBe(401);
    expect(
      (await call('GET', '/v1/operator/waitlist', { key: 'x'.repeat(40) })).status,
    ).toBe(401);
    expect((await call('GET', '/v1/operator/waitlist', { key: h.adminKey })).status).toBe(
      401,
    );
    const res = await call('POST', '/v1/operator/invites', {
      key: h.adminKey,
      body: { email: 'a@example.com', company: 'Acme' },
    });
    expect(res.status).toBe(401);
  });

  it('sees each signup move from waiting to invited to accepted', async () => {
    await call('POST', '/v1/waitlist', {
      body: {
        email: 'ada@example.com',
        company: 'Acme',
        country: 'GB',
        intent: 'control',
        referrer: 'search.example.com',
        landing: '/',
      },
    });
    // The operator reads what the website said about the sign-up.
    const listed = (await asOperator('GET', '/v1/operator/waitlist')).body.signups;
    expect(listed[0]).toMatchObject({
      email: 'ada@example.com',
      country: 'GB',
      intent: 'control',
      referrer: 'search.example.com',
      landing: '/',
      campaign: null,
    });
    await call('POST', '/v1/waitlist', {
      body: { email: 'bo@example.com', company: 'Bolt' },
    });
    const statuses = async () =>
      Object.fromEntries(
        (await asOperator('GET', '/v1/operator/waitlist')).body.signups.map(
          (s: { email: string; status: string }) => [s.email, s.status],
        ),
      );
    expect(await statuses()).toEqual({
      'ada@example.com': 'waiting',
      'bo@example.com': 'waiting',
    });

    const token = await invite('Ada@Example.com');
    expect(await statuses()).toMatchObject({
      'ada@example.com': 'invited',
      'bo@example.com': 'waiting',
    });

    await call('POST', `/v1/invites/${token}/accept`, {
      body: { organisation: 'Acme Corp' },
    });
    expect(await statuses()).toMatchObject({ 'ada@example.com': 'accepted' });
  });

  it('never stores the token itself', async () => {
    const token = await invite('hash@example.com');
    const rows = await h.db.execute(sql`select token_hash from site.invites`);
    expect(JSON.stringify(rows)).not.toContain(token);
  });
});

describe('self-serve sign-up', () => {
  it('does not send a second link to an address that just got one', async () => {
    const body = { email: 'sam@example.com', company: 'Sable', cooldown_minutes: 10 };
    expect((await asOperator('POST', '/v1/operator/invites', body)).status).toBe(201);
    const again = await asOperator('POST', '/v1/operator/invites', body);
    expect(again.status).toBe(429);
    // The operator's own invite, with no cooldown, still goes through.
    expect(
      (
        await asOperator('POST', '/v1/operator/invites', {
          email: body.email,
          company: 'Sable',
        })
      ).status,
    ).toBe(201);
  });
});

describe('an invited person', () => {
  it('sees who the invite is for, without a key', async () => {
    const token = await invite('cy@example.com', 'Cyan');
    const res = await call('GET', `/v1/invites/${token}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ email: 'cy@example.com', company: 'Cyan' });
  });

  it('makes an organisation and gets an admin key that works', async () => {
    const token = await invite('di@example.com', 'Delta');
    const res = await call('POST', `/v1/invites/${token}/accept`, {
      body: { organisation: 'Delta Ltd' },
    });
    expect(res.status).toBe(201);
    expect(res.body.admin_key).toMatch(/^rb_/);

    const tenant = await call('GET', '/v1/tenant', { key: res.body.admin_key });
    expect(tenant.status).toBe(200);
    expect(tenant.body.name).toBe('Delta Ltd');
    // A new tenant, not the one this test server started with.
    expect(res.body.tenant_id).not.toBe(h.tenantId);
  });

  it('can use an invite once', async () => {
    const token = await invite('ed@example.com');
    const first = await call('POST', `/v1/invites/${token}/accept`, {
      body: { organisation: 'Edge One' },
    });
    expect(first.status).toBe(201);
    const again = await call('POST', `/v1/invites/${token}/accept`, {
      body: { organisation: 'Edge Two' },
    });
    expect(again.status).toBe(410);
    expect((await call('GET', `/v1/invites/${token}`)).status).toBe(410);
  });

  it('makes one tenant when two accepts arrive at once', async () => {
    const token = await invite('fay@example.com');
    const both = await Promise.all([
      call('POST', `/v1/invites/${token}/accept`, { body: { organisation: 'Fern A' } }),
      call('POST', `/v1/invites/${token}/accept`, { body: { organisation: 'Fern B' } }),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 410]);
  });

  it('keeps the invite when the organisation name is taken, so they can try another', async () => {
    const token = await invite('gil@example.com');
    const taken = await call('POST', `/v1/invites/${token}/accept`, {
      body: { organisation: 'API test' },
    });
    expect(taken.status).toBe(409);
    const ok = await call('POST', `/v1/invites/${token}/accept`, {
      body: { organisation: 'Gil and Co' },
    });
    expect(ok.status).toBe(201);
  });

  it('cannot use an expired invite or a made-up token', async () => {
    const token = await invite('hal@example.com');
    await h.db
      .execute(sql`update site.invites set expires_at = now() - interval '1 minute'
      where email = 'hal@example.com'`);
    expect((await call('GET', `/v1/invites/${token}`)).status).toBe(410);
    const res = await call('POST', `/v1/invites/${token}/accept`, {
      body: { organisation: 'Halo' },
    });
    expect(res.status).toBe(410);
    expect((await call('GET', '/v1/invites/rbi_not-a-real-token')).status).toBe(404);
  });
});
