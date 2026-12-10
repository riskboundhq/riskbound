import { sql } from 'drizzle-orm';
import { httpCall, REFUND, useApi } from './api-harness';

// The money in the actions Riskbound checked: GET /v1/usage/value.

const h = useApi({ edition: () => null });

const decide = (params: Record<string, unknown>, tool = 'refund') =>
  httpCall(h.baseUrl, 'POST', '/v1/decisions', {
    key: h.agentKey,
    body: { agent: 'support-bot', tool, params },
  });
const value = (query = '') =>
  httpCall(h.baseUrl, 'GET', `/v1/usage/value${query}`, { key: h.adminKey });

describe('the value of what was checked', () => {
  it('is empty before anything carried an amount', async () => {
    const res = await value();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ days: 30, currencies: [] });
  });

  it('adds up amounts by currency and by what Riskbound answered', async () => {
    expect((await decide(REFUND(4_000))).body.outcome).toBe('allow');
    expect((await decide(REFUND(6_000))).body.outcome).toBe('allow');
    expect((await decide(REFUND(48_000))).body.outcome).toBe('ask_human');
    expect((await decide(REFUND(90_000))).body.outcome).toBe('block');
    // Another currency is kept apart, and so is an amount with no currency.
    await decide({ order_id: 'o', amount_minor: 2_000, currency: 'eur' });
    await decide({ order_id: 'o', amount_minor: 700 });
    // An action with no amount is not money.
    await decide({ note: 'hello' }, 'send_note');

    const res = await value();
    expect(res.body.currencies).toEqual([
      {
        currency: 'USD',
        actions: 4,
        checked_minor: 148_000,
        allowed_minor: 10_000,
        held_minor: 48_000,
        blocked_minor: 90_000,
      },
      {
        currency: 'EUR',
        actions: 1,
        checked_minor: 2_000,
        allowed_minor: 2_000,
        held_minor: 0,
        blocked_minor: 0,
      },
      {
        currency: '',
        actions: 1,
        checked_minor: 700,
        allowed_minor: 700,
        held_minor: 0,
        blocked_minor: 0,
      },
    ]);
  });

  it('counts only the days asked for', async () => {
    await h.db.execute(sql`update decisions set created_at = now() - interval '10 days'
      where amount_minor = 90000`);
    const week = (await value('?days=7')).body;
    expect(week.days).toBe(7);
    expect(
      week.currencies.find((c: { currency: string }) => c.currency === 'USD'),
    ).toMatchObject({ actions: 3, checked_minor: 58_000, blocked_minor: 0 });
    expect((await value('?days=0')).status).toBe(400);
    expect((await value('?days=366')).status).toBe(400);
  });

  it('is for an admin', async () => {
    expect(
      (await httpCall(h.baseUrl, 'GET', '/v1/usage/value', { key: h.agentKey })).status,
    ).toBe(403);
  });
});
