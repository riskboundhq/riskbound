// Flows 1 and 2: a tenant from the create-tenant command, then its policy,
// its agent and the agent's own key. Every other project depends on this one.
import { expect, test } from '@playwright/test';
import { api } from '../src/api';
import { createTenant } from '../src/stack';
import { isLocal, saveTenant, type Tenant } from '../src/target';

// The refund rule from docs/use-case-refunds.md, word for word, plus a
// lookup that is always allowed.
export const REFUND_POLICY = `
@id("refund-small")
permit (principal, action == Action::"act", resource == Tool::"refund")
when { context.amount_minor <= 10000 };

@id("refund-needs-approval")
permit (principal, action == Action::"act_with_approval", resource == Tool::"refund")
when { context.amount_minor <= 50000 };

@id("refund-hard-cap")
forbid (principal, action, resource == Tool::"refund")
when { context.amount_minor > 50000 };

@id("lookup-always")
permit (principal, action == Action::"act", resource == Tool::"lookup_order");
`;

const runId = Date.now().toString(36);
const agent = `support-bot-${runId}`;
let t: Tenant;

test.describe.configure({ mode: 'serial' });

test('1. create-tenant makes a tenant and prints its admin key once', async () => {
  if (!isLocal) {
    // Staging: the tenant already exists and its key comes from the
    // environment. Creating tenants there is a person's job.
    const adminKey = process.env.E2E_ADMIN_KEY!;
    const who = await api(adminKey).get('/v1/auth/key');
    expect(who.role).toBe('admin');
    t = { tenantId: who.tenantId, adminKey, agentKey: '', runId, agent };
    saveTenant(t);
    return;
  }

  const name = `E2E Acme ${runId}`;
  const made = createTenant([name]);
  expect(made.code, made.stderr).toBe(0);
  const tenantId = /Tenant created: (\S+)/.exec(made.stdout)?.[1];
  const adminKey = /Admin key: (\S+)/.exec(made.stdout)?.[1];
  expect(tenantId).toBeTruthy();
  expect(adminKey).toBeTruthy();
  t = { tenantId: tenantId!, adminKey: adminKey!, agentKey: '', runId, agent };
  saveTenant(t);

  // The key works, and it is the key of that tenant.
  const admin = api(t.adminKey);
  const tenantRow = await admin.get('/v1/tenant');
  expect(tenantRow).toMatchObject({ id: t.tenantId, name, killSwitch: false });
  expect(await admin.get('/v1/auth/key')).toMatchObject({
    tenantId: t.tenantId,
    role: 'admin',
  });

  // A second run with the same name, in any case, creates nothing.
  const again = createTenant(['--name', name.toUpperCase()]);
  expect(again.code).toBe(3);
  expect(again.stdout).not.toContain('Admin key:');

  // Bad arguments are refused before anything is touched.
  expect(createTenant([]).code).toBe(2);

  // A made-up key gets nowhere.
  expect((await api('rb_admin_not_a_real_key').raw('GET', '/v1/tenant')).status).toBe(
    401,
  );
});

test('2. set a policy: store a version, make it live, register the agent', async () => {
  const admin = api(t.adminKey);

  const stored = await admin.post('/v1/policies', {
    source: REFUND_POLICY,
    note: `e2e run ${runId}`,
  });
  expect(stored.version).toBeGreaterThan(0);

  // Stored is not live. Try it first: the draft decides, nothing is recorded.
  const sim = await admin.post('/v1/policies/simulate', {
    source: REFUND_POLICY,
    agent,
    tool: 'refund',
    params: { amount_minor: 48000 },
  });
  expect(JSON.stringify(sim)).toContain('ask_human');

  await admin.post(`/v1/policies/${stored.version}/activate`, { actor: 'E2E Setup' });
  const versions: Array<{ version: number; active: boolean }> =
    await admin.get('/v1/policies');
  expect(versions.filter((v) => v.active).map((v) => v.version)).toEqual([
    stored.version,
  ]);

  // A policy with a syntax error is refused and changes nothing.
  const bad = await admin.raw('POST', '/v1/policies', {
    source: 'permit (principal, action',
  });
  expect(bad.status).toBe(400);

  // The agent, with the daily cap and rate from the use case. The rate is
  // higher than the use case's 30 a minute so the suite never trips it.
  await admin.post('/v1/agents', {
    key: agent,
    name: 'Support bot (e2e)',
    daily_spend_cap_minor: 200_000,
    rate_per_minute: 300,
  });
  const agents: Array<{ key: string; status: string }> = await admin.get('/v1/agents');
  expect(agents.find((a) => a.key === agent)).toMatchObject({ status: 'active' });
});

test('2b. make the agent its own key with the key routes', async () => {
  const admin = api(t.adminKey);

  const made = await admin.post('/v1/keys', {
    name: `e2e agent ${runId}`,
    role: 'agent',
    actor: 'E2E Setup',
  });
  expect(made.key).toMatch(/^rb_agent_/);
  expect(made.prefix).toBe(made.key.slice(0, 14));
  t = { ...t, agentKey: made.key };
  saveTenant(t);

  // Listed with role and prefix, never the key itself.
  const keys: Array<Record<string, unknown>> = await admin.get('/v1/keys');
  expect(keys.find((k) => k.id === made.id)).toMatchObject({
    role: 'agent',
    prefix: made.prefix,
    revokedAt: null,
  });
  expect(JSON.stringify(keys)).not.toContain(made.key);

  // An agent key decides, nothing more: no admin routes, no making keys.
  const agentApi = api(made.key);
  expect(await agentApi.get('/v1/auth/key')).toMatchObject({
    tenantId: t.tenantId,
    role: 'agent',
  });
  expect((await agentApi.raw('GET', '/v1/tenant')).status).toBe(403);
  expect((await agentApi.raw('POST', '/v1/keys', { name: 'more' })).status).toBe(403);

  // A spare key, revoked: it stops working at once.
  const spare = await admin.post('/v1/keys', { name: `e2e spare ${runId}` });
  expect((await api(spare.key).raw('GET', '/v1/auth/key')).status).toBe(200);
  await admin.post(`/v1/keys/${spare.id}/revoke`, { actor: 'E2E Setup' });
  expect((await api(spare.key).raw('GET', '/v1/auth/key')).status).toBe(401);
  const after: Array<Record<string, unknown>> = await admin.get('/v1/keys');
  expect(after.find((k) => k.id === spare.id)?.revokedAt).toBeTruthy();
});
