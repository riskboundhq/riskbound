import { httpCall, useApi } from './api-harness';

// The cover programme with no settings (docs/adr/0052): the state of
// every server until its operator names a provider, a cap and the terms.

// Switched on, but with no provider, cap or terms: still off.
const h = useApi({ edition: () => null, env: { COVER_PROGRAMME: true } });

it('offers nothing and enrols nobody', async () => {
  const status = await httpCall(h.baseUrl, 'GET', '/v1/programme', { key: h.adminKey });
  expect(status.status).toBe(200);
  expect(status.body.open).toBe(false);
  expect(status.body.offer).toBeUndefined();
  const enrol = await httpCall(h.baseUrl, 'POST', '/v1/programme/enrol', {
    key: h.adminKey,
    body: { accept_terms_version: '1' },
  });
  expect(enrol.status).toBe(409);
  const claim = await httpCall(h.baseUrl, 'POST', '/v1/programme/claims', {
    key: h.adminKey,
    body: { incident_id: '00000000-0000-4000-8000-000000000000', amount_minor: 100 },
  });
  expect(claim.status).toBe(409);
});
