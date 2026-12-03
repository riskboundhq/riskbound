import { eq } from 'drizzle-orm';
import { tenants } from '../src/db/schema';
import { httpCall, REFUND, useApi } from './api-harness';

// Usage on a hosted service (docs/adr/0024): checked actions are counted per
// tenant per month, and requests past the allowance are refused. This server
// allows three a month.

const h = useApi({ edition: () => null, env: { CLOUD_FREE_ACTIONS: 3 } });

const ask = (order: string) =>
  httpCall(h.baseUrl, 'POST', '/v1/decisions', {
    key: h.agentKey,
    body: {
      agent: 'support-bot',
      tool: 'refund',
      params: { ...REFUND(1000), order_id: order },
    },
  });
const usage = () => httpCall(h.baseUrl, 'GET', '/v1/usage', { key: h.adminKey });

describe('the monthly allowance', () => {
  it('starts with nothing used', async () => {
    const res = await usage();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ checked_actions: 0, included: 3, remaining: 3 });
    expect(new Date(res.body.period_start).getUTCDate()).toBe(1);
  });

  it('counts each request and refuses the one past the allowance', async () => {
    expect((await ask('ord_1')).status).toBe(200);
    expect((await ask('ord_2')).status).toBe(200);
    expect((await ask('ord_3')).status).toBe(200);
    expect((await usage()).body).toMatchObject({ checked_actions: 3, remaining: 0 });

    const over = await ask('ord_4');
    expect(over.status).toBe(402);
    expect(over.body.code).toBe('quota_exceeded');
    // Nothing was decided or recorded for the refused request.
    expect((await usage()).body.checked_actions).toBe(3);
  });

  it('is only for an admin to read', async () => {
    expect(
      (await httpCall(h.baseUrl, 'GET', '/v1/usage', { key: h.agentKey })).status,
    ).toBe(403);
  });

  it('gives way to a limit set on the tenant: 0 there means no limit', async () => {
    await h.db.update(tenants).set({ actionLimit: 0 }).where(eq(tenants.id, h.tenantId));
    expect((await ask('ord_5')).status).toBe(200);
    expect((await usage()).body).toMatchObject({
      checked_actions: 4,
      included: null,
      remaining: null,
    });

    await h.db.update(tenants).set({ actionLimit: 5 }).where(eq(tenants.id, h.tenantId));
    expect((await ask('ord_6')).status).toBe(200);
    expect((await ask('ord_7')).status).toBe(402);
  });
});
