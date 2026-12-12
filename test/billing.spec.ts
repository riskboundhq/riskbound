import { createHmac } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { rowsOf } from '../src/db/rows';
import { BILLING, type BillingService } from '../src/modules/billing/billing.service';
import { webhookSignatureChecks } from '../src/modules/billing/stripe';
import { httpCall, REFUND, useApi } from './api-harness';

// Billing (docs/adr/0051): an organisation adds a way to pay through
// Stripe, and checks past the free allowance are billed, not refused.
// Stripe is played by a fake here: nothing in this file calls it.

const SECRET = 'whsec_test123';

const h = useApi({
  edition: () => null,
  env: {
    CLOUD_FREE_ACTIONS: 3,
    STRIPE_SECRET_KEY: 'sk_test_abc123',
    STRIPE_WEBHOOK_SECRET: SECRET,
    STRIPE_PRICE_ID: 'price_abc123',
    DASHBOARD_URL: 'https://app.example.test',
  },
});

const calls: {
  path: string;
  params: URLSearchParams;
  headers: Record<string, string>;
}[] = [];
let failNext = false;

beforeAll(() => {
  h.app.get<BillingService>(BILLING).fetch = async (url, init) => {
    const path = new URL(url).pathname;
    calls.push({ path, params: new URLSearchParams(init.body), headers: init.headers });
    if (failNext) {
      failNext = false;
      return {
        ok: false,
        status: 500,
        json: async () => ({ error: { message: 'down' } }),
      };
    }
    const body =
      path === '/v1/customers'
        ? { id: 'cus_test1' }
        : path === '/v1/checkout/sessions'
          ? { url: 'https://checkout.stripe.com/c/pay/cs_test_1' }
          : path === '/v1/billing_portal/sessions'
            ? { url: 'https://billing.stripe.com/p/session/test_1' }
            : {};
    return { ok: true, status: 200, json: async () => body };
  };
});

const asAdmin = (method: 'GET' | 'POST', path: string, body?: unknown) =>
  httpCall(h.baseUrl, method, path, { key: h.adminKey, body });

const decide = () =>
  httpCall(h.baseUrl, 'POST', '/v1/decisions', {
    key: h.agentKey,
    body: { agent: 'support-bot', tool: 'refund', params: REFUND(1_000) },
  });

async function notice(event: unknown, opts: { secret?: string; at?: number } = {}) {
  const raw = JSON.stringify(event);
  const t = opts.at ?? Math.floor(Date.now() / 1000);
  const v1 = createHmac('sha256', opts.secret ?? SECRET)
    .update(`${t}.${raw}`)
    .digest('hex');
  const res = await fetch(`${h.baseUrl}/v1/billing/stripe`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'stripe-signature': `t=${t},v1=${v1}`,
    },
    body: raw,
  });
  return res.status;
}

const subscription = (status: string, type = 'customer.subscription.updated') => ({
  type,
  data: {
    object: {
      id: 'sub_test1',
      customer: 'cus_test1',
      status,
      current_period_end: 1_900_000_000,
    },
  },
});

describe('the signature on a notice', () => {
  const now = new Date(1_800_000_000_000);
  const sign = (t: number, raw: string, secret = SECRET) =>
    `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex')}`;

  it('checks for the right secret and the exact body', () => {
    expect(webhookSignatureChecks(SECRET, sign(1_800_000_000, '{}'), '{}', now)).toBe(
      true,
    );
    expect(webhookSignatureChecks(SECRET, sign(1_800_000_000, '{}'), '{ }', now)).toBe(
      false,
    );
    expect(
      webhookSignatureChecks(SECRET, sign(1_800_000_000, '{}', 'whsec_other'), '{}', now),
    ).toBe(false);
  });

  it('refuses an old notice, a missing header and a header with no signature', () => {
    expect(webhookSignatureChecks(SECRET, sign(1_799_999_000, '{}'), '{}', now)).toBe(
      false,
    );
    expect(webhookSignatureChecks(SECRET, undefined, '{}', now)).toBe(false);
    expect(webhookSignatureChecks(SECRET, 't=1800000000', '{}', now)).toBe(false);
  });
});

describe('billing', () => {
  it('starts with nothing, and the allowance refuses', async () => {
    const res = await asAdmin('GET', '/v1/billing');
    expect(res.body).toEqual({
      open: true,
      status: 'none',
      paying: false,
      currentPeriodEnd: null,
      canManage: false,
    });
    for (let i = 0; i < 3; i++) expect((await decide()).status).toBe(200);
    expect((await decide()).status).toBe(402);
  });

  it('gives a link to Stripe, naming the organisation and nothing of a person', async () => {
    const res = await asAdmin('POST', '/v1/billing/checkout', { actor: 'Ada' });
    expect(res.status).toBe(200);
    expect(res.body.url).toBe('https://checkout.stripe.com/c/pay/cs_test_1');
    const customer = calls.find((c) => c.path === '/v1/customers')!;
    expect([...customer.params.keys()].sort()).toEqual(['metadata[tenant_id]', 'name']);
    expect(customer.headers.authorization).toBe('Bearer sk_test_abc123');
    const session = calls.find((c) => c.path === '/v1/checkout/sessions')!;
    expect(session.params.get('mode')).toBe('subscription');
    expect(session.params.get('customer')).toBe('cus_test1');
    expect(session.params.get('line_items[0][price]')).toBe('price_abc123');
    expect(session.params.get('line_items[0][quantity]')).toBeNull();
    expect(session.params.get('success_url')).toBe(
      'https://app.example.test/billing?paid=1',
    );
    // The customer is made once.
    await asAdmin('POST', '/v1/billing/checkout', {});
    expect(calls.filter((c) => c.path === '/v1/customers')).toHaveLength(1);
  });

  it('believes only a notice Stripe signed', async () => {
    expect(await notice(subscription('active'), { secret: 'whsec_wrong' })).toBe(404);
    expect(await notice(subscription('active'), { at: 1_000_000_000 })).toBe(404);
    expect((await asAdmin('GET', '/v1/billing')).body.paying).toBe(false);
  });

  it('ignores a notice about a customer this server did not make', async () => {
    const other = subscription('active');
    other.data.object.customer = 'cus_someone_else';
    expect(await notice(other)).toBe(200);
    expect((await asAdmin('GET', '/v1/billing')).body.paying).toBe(false);
  });

  it('once paying, is billed past the allowance instead of refused', async () => {
    expect(await notice(subscription('active', 'customer.subscription.created'))).toBe(
      200,
    );
    const res = await asAdmin('GET', '/v1/billing');
    expect(res.body).toMatchObject({ status: 'active', paying: true, canManage: true });
    expect(res.body.currentPeriodEnd).toBe(new Date(1_900_000_000_000).toISOString());
    expect((await decide()).status).toBe(200);
    expect((await decide()).status).toBe(200);
    // The allowance shown is still what is included.
    expect((await asAdmin('GET', '/v1/usage')).body.included).toBe(3);
    const changed = rowsOf<{ payload: Record<string, unknown> }>(
      await h.db.execute(sql`select payload from events where type = 'billing.changed'`),
    );
    expect(changed.map((e) => e.payload)).toEqual([{ from: 'none', to: 'active' }]);
    // A second checkout is refused: it already pays.
    expect((await asAdmin('POST', '/v1/billing/checkout', {})).status).toBe(409);
  });

  it('reports what was checked since paying started, once', async () => {
    const billing = h.app.get<BillingService>(BILLING);
    calls.length = 0;
    expect(await billing.report()).toEqual({ reported: 1, failed: 0 });
    const [sent] = calls;
    expect(sent!.path).toBe('/v1/billing/meter_events');
    expect(sent!.params.get('event_name')).toBe('checked_actions');
    expect(sent!.params.get('payload[stripe_customer_id]')).toBe('cus_test1');
    // The two checked after paying started. The three before were free.
    expect(sent!.params.get('payload[value]')).toBe('2');
    expect(sent!.params.get('identifier')).toBeTruthy();
    // Nothing new, nothing sent.
    calls.length = 0;
    expect(await billing.report()).toEqual({ reported: 0, failed: 0 });
    expect(calls).toHaveLength(0);
  });

  it('reports next time what Stripe did not take', async () => {
    const billing = h.app.get<BillingService>(BILLING);
    expect((await decide()).status).toBe(200);
    failNext = true;
    expect(await billing.report()).toEqual({ reported: 0, failed: 1 });
    calls.length = 0;
    expect(await billing.report()).toEqual({ reported: 1, failed: 0 });
    expect(calls[0]!.params.get('payload[value]')).toBe('1');
  });

  it('gives a link to manage the card and invoices', async () => {
    const res = await asAdmin('POST', '/v1/billing/portal');
    expect(res.body.url).toBe('https://billing.stripe.com/p/session/test_1');
  });

  it('goes back to the allowance when a payment fails or it is cancelled', async () => {
    expect(
      await notice({
        type: 'invoice.payment_failed',
        data: { object: { customer: 'cus_test1' } },
      }),
    ).toBe(200);
    expect((await asAdmin('GET', '/v1/billing')).body).toMatchObject({
      status: 'past_due',
      paying: false,
    });
    expect((await decide()).status).toBe(402);
    expect(await notice(subscription('active'))).toBe(200);
    expect((await decide()).status).toBe(200);
    expect(await notice(subscription('canceled', 'customer.subscription.deleted'))).toBe(
      200,
    );
    expect((await asAdmin('GET', '/v1/billing')).body.status).toBe('cancelled');
    expect((await decide()).status).toBe(402);
  });

  it('is for admins', async () => {
    const res = await httpCall(h.baseUrl, 'GET', '/v1/billing', { key: h.agentKey });
    expect(res.status).toBe(403);
  });
});
