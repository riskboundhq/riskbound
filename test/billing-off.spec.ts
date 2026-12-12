import { httpCall, useApi } from './api-harness';

// Billing with no Stripe settings (docs/adr/0051): the state of every
// self-hosted server, and of Riskbound Cloud until Stripe is set up.

const h = useApi({ edition: () => null });

it('says it is not open, gives no link and takes no notice', async () => {
  const status = await httpCall(h.baseUrl, 'GET', '/v1/billing', { key: h.adminKey });
  expect(status.body).toMatchObject({ open: false, status: 'none', paying: false });
  const checkout = await httpCall(h.baseUrl, 'POST', '/v1/billing/checkout', {
    key: h.adminKey,
    body: {},
  });
  expect(checkout.status).toBe(409);
  const notice = await fetch(`${h.baseUrl}/v1/billing/stripe`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'stripe-signature': 't=1,v1=00' },
    body: '{}',
  });
  expect(notice.status).toBe(404);
});
