import type { ReadableSpan } from '@opentelemetry/sdk-trace';

// Request params full of things that must never leave the process. Telemetry
// tests send them and check that none of it is in any span.
export const SECRETS = {
  card_number: '4111111111111111',
  customer_email: 'jane.doe@example.com',
  api_key: 'rb_live_should_never_appear',
  note: 'refund for order 8812, customer is upset',
};

// Everything a span carries, as text, to search for leaks.
function everything(spans: ReadableSpan[]): string {
  return JSON.stringify(
    spans.map((s) => ({
      name: s.name,
      attributes: s.attributes,
      events: s.events,
      status: s.status,
      links: s.links,
      resource: s.resource.attributes,
    })),
  );
}

export function expectNoSecrets(spans: ReadableSpan[]) {
  const text = everything(spans);
  for (const value of Object.values(SECRETS)) expect(text).not.toContain(value);
  for (const key of Object.keys(SECRETS)) expect(text).not.toContain(key);
  expect(text).not.toContain('amount_minor');
  expect(text).not.toContain('idem-');
}
