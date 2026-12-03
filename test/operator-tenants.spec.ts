import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Env } from '../src/config/env';
import { httpCall, REFUND, useApi } from './api-harness';

// The operator's view of tenants, setting a limit, and usage alerts
// (docs/adr/0025). This server allows five checked actions a month and
// sends alerts to a receiver that the test runs.

const OPERATOR_KEY = 'operator-key-for-tests-0123456789abcdef';

interface Alert {
  authorization: string | undefined;
  body: {
    type: string;
    level: number;
    tenant_id: string;
    name: string;
    contact_email?: string;
    checked_actions: number;
    included: number;
  };
}
const alerts: Alert[] = [];
let receiver: Server;

// Filled in before the API starts, once the receiver has a port.
const env: Partial<Env> = {
  WAITLIST: true,
  RISKBOUND_OPERATOR_KEY: OPERATOR_KEY,
  CLOUD_FREE_ACTIONS: 5,
};

beforeAll(async () => {
  receiver = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      alerts.push({ authorization: req.headers.authorization, body: JSON.parse(raw) });
      res.end('{}');
    });
  });
  await new Promise<void>((resolve) => receiver.listen(0, '127.0.0.1', resolve));
  env.USAGE_ALERT_WEBHOOK_URL = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/alert`;
});
afterAll(() => receiver?.close());

const h = useApi({ edition: () => null, env });

const ask = (order: string) =>
  httpCall(h.baseUrl, 'POST', '/v1/decisions', {
    key: h.agentKey,
    body: {
      agent: 'support-bot',
      tool: 'refund',
      params: { ...REFUND(1000), order_id: order },
    },
  });
const asOperator = (method: 'GET' | 'POST', path: string, body?: unknown) =>
  httpCall(h.baseUrl, method, path, { key: OPERATOR_KEY, body });
const mine = async () =>
  (await asOperator('GET', '/v1/operator/tenants')).body.tenants.find(
    (t: { id: string }) => t.id === h.tenantId,
  );
const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

describe('the operator and tenants', () => {
  it('needs the operator key', async () => {
    expect((await httpCall(h.baseUrl, 'GET', '/v1/operator/tenants')).status).toBe(401);
    const res = await httpCall(
      h.baseUrl,
      'POST',
      `/v1/operator/tenants/${h.tenantId}/limit`,
      {
        key: h.adminKey,
        body: { action_limit: 0 },
      },
    );
    expect(res.status).toBe(401);
  });

  it('lists each tenant with its usage and the limit that applies', async () => {
    await ask('ord_1');
    expect(await mine()).toMatchObject({
      name: 'API test',
      action_limit: null,
      included: 5,
      checked_actions: 1,
      contact_email: null,
    });
  });

  it('warns once at four fifths of the allowance, and once when it is used up', async () => {
    await ask('ord_2');
    await ask('ord_3');
    await settle();
    expect(alerts).toHaveLength(0);

    await ask('ord_4'); // four of five
    await settle();
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({
      authorization: `Bearer ${OPERATOR_KEY}`,
      body: {
        type: 'usage.alert',
        level: 80,
        tenant_id: h.tenantId,
        name: 'API test',
        checked_actions: 4,
        included: 5,
      },
    });

    await ask('ord_5');
    expect((await ask('ord_6')).status).toBe(402);
    expect((await ask('ord_7')).status).toBe(402);
    await settle();
    expect(alerts.map((a) => a.body.level)).toEqual([80, 100]);
  });

  it('lets the operator raise a limit, which works at once', async () => {
    const res = await asOperator('POST', `/v1/operator/tenants/${h.tenantId}/limit`, {
      action_limit: 50,
    });
    expect(res).toMatchObject({ status: 200, body: { ok: true } });
    expect((await ask('ord_8')).status).toBe(200);
    expect(await mine()).toMatchObject({ action_limit: 50, included: 50 });

    await asOperator('POST', `/v1/operator/tenants/${h.tenantId}/limit`, {
      action_limit: 0,
    });
    expect(await mine()).toMatchObject({ action_limit: 0, included: null });

    await asOperator('POST', `/v1/operator/tenants/${h.tenantId}/limit`, {
      action_limit: null,
    });
    expect(await mine()).toMatchObject({ action_limit: null, included: 5 });
  });

  it('answers 404 for a tenant that does not exist, and 400 for a bad limit', async () => {
    const missing = await asOperator(
      'POST',
      '/v1/operator/tenants/00000000-0000-4000-8000-000000000000/limit',
      { action_limit: 10 },
    );
    expect(missing.status).toBe(404);
    const bad = await asOperator('POST', `/v1/operator/tenants/${h.tenantId}/limit`, {
      action_limit: -1,
    });
    expect(bad.status).toBe(400);
  });

  it('names the address an invited tenant signed up with, and tells the receiver it was made', async () => {
    const before = alerts.length;
    const invite = await asOperator('POST', '/v1/operator/invites', {
      email: 'owner@example.com',
      company: 'Invited Co',
    });
    const made = await httpCall(
      h.baseUrl,
      'POST',
      `/v1/invites/${invite.body.token}/accept`,
      {
        body: { organisation: 'Invited Co' },
      },
    );
    const list = (await asOperator('GET', '/v1/operator/tenants')).body.tenants;
    expect(list.find((t: { id: string }) => t.id === made.body.tenant_id)).toMatchObject({
      name: 'Invited Co',
      contact_email: 'owner@example.com',
      checked_actions: 0,
      last_active_at: null,
      recent_actions: 0,
      agents: 0,
    });

    await settle();
    const event = alerts.slice(before).find((a) => a.body.type === 'tenant.created');
    expect(event).toMatchObject({
      authorization: `Bearer ${OPERATOR_KEY}`,
      body: {
        tenant_id: made.body.tenant_id,
        name: 'Invited Co',
        contact_email: 'owner@example.com',
      },
    });
    // The new organisation's key is never sent to the receiver.
    expect(JSON.stringify(event)).not.toContain(made.body.admin_key);
  });

  it('shows what a tenant has done lately', async () => {
    expect(await mine()).toMatchObject({ agents: 1 });
    const t = await mine();
    expect(t.recent_actions).toBeGreaterThanOrEqual(5);
    expect(new Date(t.last_active_at).getTime()).toBeGreaterThan(Date.now() - 60_000);
  });

  it('gives day-by-day totals, oldest first, with today last', async () => {
    expect((await httpCall(h.baseUrl, 'GET', '/v1/operator/activity')).status).toBe(401);
    const res = await asOperator('GET', '/v1/operator/activity');
    expect(res.status).toBe(200);
    const daily = res.body.daily as {
      day: string;
      tenants: number;
      checked_actions: number;
    }[];
    expect(daily).toHaveLength(14);
    const today = daily[daily.length - 1]!;
    expect(today.day).toBe(new Date().toISOString().slice(0, 10));
    expect(today.checked_actions).toBeGreaterThanOrEqual(5);
    expect(today.tenants).toBeGreaterThanOrEqual(2);
    expect(daily[0]!.checked_actions).toBe(0);
  });
});
