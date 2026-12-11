import { sql } from 'drizzle-orm';
import { tenants } from '../src/db/schema';
import { rowsOf } from '../src/db/rows';
import { runWithTenant } from '../src/db/tenant-scope';
import { AGENTS, type AgentsService } from '../src/modules/agents/agents.service';
import { API_KEYS, type ApiKeysService } from '../src/modules/auth/api-keys.service';
import { POLICY_STORE, type PolicyStore } from '../src/modules/policy/policy.store';
import { httpCall, useApi } from './api-harness';

// What an organisation requires of an outside agent (docs/adr/0045). Two
// organisations on one server: the holder runs the agent "support-bot",
// the host sets the rules and admits it, or does not.

const h = useApi({ edition: () => null });

const AUDIENCE = 'https://tools.host.example/mcp';
const HOST_POLICY = `
@id("visitors-refund")
permit (principal, action == Action::"act", resource == Tool::"refund")
when { context.amount_minor <= 5000 };
`;

const host = { tenantId: '', adminKey: '', gatewayKey: '' };

type Method = 'GET' | 'POST' | 'PUT';
const call = (method: Method, path: string, key: string, body?: unknown) =>
  httpCall(h.baseUrl, method, path, { key, body });
const holder = (method: Method, path: string, body?: unknown) =>
  call(method, path, h.adminKey, body);
const asHost = (method: Method, path: string, body?: unknown) =>
  call(method, path, host.adminKey, body);
const events = async (tenantId: string, type: string) =>
  rowsOf<{ payload: Record<string, unknown> }>(
    await h.db.execute(
      sql`select payload from events where tenant_id = ${tenantId} and type = ${type} order by seq`,
    ),
  );
const issue = async (key = h.adminKey) =>
  (await call('POST', '/v1/passports', key, { agent: 'support-bot', audience: AUDIENCE }))
    .body.passport as string;
const check = (passport: string) =>
  asHost('POST', '/v1/passports/check', { passport, audience: AUDIENCE });

beforeAll(async () => {
  const [tenant] = await h.db.insert(tenants).values({ name: 'Host Co' }).returning();
  host.tenantId = tenant!.id;
  await runWithTenant(host.tenantId, async () => {
    const keys = h.app.get<ApiKeysService>(API_KEYS);
    host.adminKey = (await keys.create(host.tenantId, 'admin', 'admin')).key;
    await h.app.get<AgentsService>(AGENTS).register(host.tenantId, {
      key: 'visitors',
      name: 'Outside agents',
      dailySpendCapMinor: 200_000,
      ratePerMinute: 1_000,
    });
    const policies = h.app.get<PolicyStore>(POLICY_STORE);
    const policy = await policies.create(host.tenantId, HOST_POLICY);
    await policies.activate(host.tenantId, policy.version, 'test');
  });
  host.gatewayKey = (
    await asHost('POST', '/v1/gateway-keys', {
      name: 'tools gateway',
      agents: ['visitors'],
    })
  ).body.key;
  // The host admits passports, and lists the holder.
  await asHost('PUT', '/v1/passports/admission', { mode: 'listed' });
  const org = (await holder('GET', '/v1/passports/org')).body.org.id;
  await asHost('POST', '/v1/passports/admission/orgs', { org_id: org, label: 'Vendor' });
});

describe('requirements', () => {
  it('start empty, ask nothing and admit as before', async () => {
    const none = await asHost('GET', '/v1/requirements');
    expect(none.body).toMatchObject({
      rules: {},
      asks: [],
      enforce: false,
      published: null,
      updatedAt: null,
    });
    expect((await check(await issue())).body.admitted).toBe(true);
  });

  it('are set by an admin from a fixed list, and go on the record', async () => {
    expect(
      (await call('PUT', '/v1/requirements', h.agentKey, { rules: {}, enforce: true }))
        .status,
    ).toBe(403);
    expect(
      (
        await asHost('PUT', '/v1/requirements', {
          rules: { trust_me: true },
          enforce: true,
        })
      ).status,
    ).toBe(400);

    const set = await asHost('PUT', '/v1/requirements', {
      rules: { live_policy: true, key_bound: true, attack_test: 'holds' },
      enforce: false,
      actor: 'Sec Ops',
    });
    expect(set.status).toBe(200);
    expect(set.body).toMatchObject({
      rules: { live_policy: true, key_bound: true, attack_test: 'holds' },
      enforce: false,
      updatedBy: 'Sec Ops',
    });
    expect(set.body.asks.map((a: { rule: string }) => a.rule)).toEqual([
      'key_bound',
      'live_policy',
      'attack_test',
    ]);
    const [event] = (await events(host.tenantId, 'requirements.changed')).slice(-1);
    expect(event!.payload).toMatchObject({
      rules: { live_policy: true, key_bound: true, attack_test: 'holds' },
      enforce: false,
      actor: 'Sec Ops',
    });
    // In the feed, with the rules by name.
    const feed = await asHost('GET', '/v1/feed?category=config&limit=100');
    const item = feed.body.items.find(
      (i: { type: string }) => i.type === 'requirements.changed',
    );
    expect(item).toMatchObject({
      summary:
        'The requirements for outside agents were changed by Sec Ops, and are not enforced',
      detail: { enforce: false, rules: { live_policy: true, attack_test: 'holds' } },
    });
    // Written down but not enforced, they refuse nobody.
    expect((await check(await issue())).body.admitted).toBe(true);
  });

  it('refuse a passport that does not meet them once enforced, and say which', async () => {
    await asHost('PUT', '/v1/requirements', {
      rules: { live_policy: true, key_bound: true, attack_test: 'holds' },
      enforce: true,
    });
    // Asked for with an admin key, by an organisation that ran no attack test.
    const refused = await check(await issue());
    expect(refused.body).toMatchObject({
      admitted: false,
      reason: 'requirements_not_met',
      unmet: ['key_bound', 'attack_test'],
    });
    const [seen] = (await events(host.tenantId, 'passport.presented')).slice(-1);
    expect(seen!.payload).toMatchObject({
      admitted: false,
      reason: 'requirements_not_met',
      unmet: ['key_bound', 'attack_test'],
    });
    const admission = await asHost('GET', '/v1/passports/admission');
    expect(admission.body.seen[0]).toMatchObject({
      admitted: false,
      reason: 'requirements_not_met',
      unmet: ['key_bound', 'attack_test'],
    });

    // An action that comes on that passport is blocked, whatever the policy says.
    const blocked = await call('POST', '/v1/decisions', host.gatewayKey, {
      agent: 'visitors',
      tool: 'refund',
      params: { order_id: 'ord_9', amount_minor: 1000, currency: 'USD' },
      passport: { token: await issue(), audience: AUDIENCE },
    });
    expect(blocked.body.outcome).toBe('block');
    expect(blocked.body.reasons).toContain('passport_requirements_not_met');

    // With rules it meets, it is admitted again.
    await asHost('PUT', '/v1/requirements', {
      rules: { live_policy: true },
      enforce: true,
    });
    expect((await check(await issue())).body.admitted).toBe(true);
  });

  it('are read by anyone with the link once published, and by nobody after', async () => {
    await asHost('PUT', '/v1/requirements', { rules: {}, enforce: false });
    const empty = await asHost('POST', '/v1/requirements/publish', { name: 'Host Co' });
    expect(empty.status).toBe(409);
    await asHost('PUT', '/v1/requirements', {
      rules: { live_policy: true, attack_test: 'holds', attack_test_max_age_days: 90 },
      enforce: true,
    });
    // A name with markup in it is refused: it is printed on a public page.
    expect(
      (await asHost('POST', '/v1/requirements/publish', { name: '<b>Host</b>' })).status,
    ).toBe(400);

    const shown = await asHost('POST', '/v1/requirements/publish', {
      name: 'Host Co',
      actor: 'Sec Ops',
    });
    const id = shown.body.published.id as string;
    expect(id).toMatch(/^rbq_/);
    // Publishing again keeps the link.
    const again = await asHost('POST', '/v1/requirements/publish', {
      name: 'Host Co Ltd',
    });
    expect(again.body.published.id).toBe(id);

    const open = await httpCall(h.baseUrl, 'GET', `/v1/required/${id}`);
    expect(open.status).toBe(200);
    expect(open.body).toMatchObject({
      id,
      name: 'Host Co Ltd',
      enforced: true,
      rules: { live_policy: true, attack_test: 'holds', attack_test_max_age_days: 90 },
    });
    expect(open.body.asks).toHaveLength(3);
    expect(open.body.note).toContain('not a certification');
    expect(JSON.stringify(open.body)).not.toContain(host.tenantId);

    // The holder reads its own agent against them before it tries.
    const own = await holder('POST', `/v1/requirements/check/${id}`, {
      agent: 'support-bot',
    });
    expect(own.status).toBe(200);
    expect(own.body).toMatchObject({
      name: 'Host Co Ltd',
      agent: 'support-bot',
      met: false,
    });
    expect(
      own.body.results.map((r: { rule: string; met: boolean }) => [r.rule, r.met]),
    ).toEqual([
      ['live_policy', true],
      ['attack_test', false],
      ['attack_test_max_age_days', false],
    ]);
    // Nothing of it reaches the host.
    expect(
      JSON.stringify(await events(host.tenantId, 'passport.presented')),
    ).not.toContain('attack_test_max_age_days');
    expect(
      (await holder('POST', `/v1/requirements/check/${id}`, { agent: 'nobody' })).status,
    ).toBe(404);
    expect(
      (
        await call('POST', `/v1/requirements/check/${id}`, h.agentKey, {
          agent: 'support-bot',
        })
      ).status,
    ).toBe(403);

    expect(
      (await httpCall(h.baseUrl, 'GET', '/v1/required/rbq_madeupmadeup0000')).status,
    ).toBe(404);
    expect((await httpCall(h.baseUrl, 'GET', '/v1/required/nonsense')).status).toBe(404);

    const down = await asHost('POST', '/v1/requirements/unpublish', {});
    expect(down.body.published).toBeNull();
    expect((await httpCall(h.baseUrl, 'GET', `/v1/required/${id}`)).status).toBe(404);
    const published = await events(host.tenantId, 'requirements.published');
    expect(published.map((e) => e.payload.on)).toEqual([true, true, false]);
  });
});
