import { createHmac, timingSafeEqual } from 'node:crypto';

// The few calls Riskbound makes to Stripe, over its plain HTTP API
// (docs/adr/0051). No library: four calls and one signature check.

export const STRIPE_API = 'https://api.stripe.com';
// A notice older than this is refused, so a captured one cannot be replayed.
export const WEBHOOK_TOLERANCE_S = 300;

export type StripeFetch = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export class StripeError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

// Stripe takes form-encoded bodies, with brackets for nesting.
export function formBody(params: Record<string, string | number | undefined>): string {
  const out = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined) out.set(k, String(v));
  }
  return out.toString();
}

export async function stripeCall(
  fetchFn: StripeFetch,
  secretKey: string,
  path: string,
  params: Record<string, string | number | undefined>,
  // Stripe makes a call with the same key once, so a retry charges nothing twice.
  idempotencyKey?: string,
): Promise<Record<string, unknown>> {
  const res = await fetchFn(`${STRIPE_API}${path}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${secretKey}`,
      'content-type': 'application/x-www-form-urlencoded',
      ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}),
    },
    body: formBody(params),
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const error = body.error as { message?: string } | undefined;
    // Stripe's own message can name the request. Never the key.
    throw new StripeError(res.status, error?.message ?? `Stripe answered ${res.status}`);
  }
  return body;
}

// Checks the Stripe-Signature header: "t=<seconds>,v1=<hex>[,v1=<hex>]",
// where v1 is HMAC-SHA256 of "<t>.<raw body>" with the endpoint's secret.
export function webhookSignatureChecks(
  secret: string,
  header: string | undefined,
  rawBody: string | undefined,
  now: Date,
): boolean {
  if (!header || rawBody === undefined) return false;
  let t: string | undefined;
  const given: string[] = [];
  for (const part of header.split(',')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k === 't') t = v;
    if (k === 'v1') given.push(v);
  }
  if (!t || !/^\d{1,12}$/.test(t) || given.length === 0) return false;
  if (Math.abs(now.getTime() / 1000 - Number(t)) > WEBHOOK_TOLERANCE_S) return false;
  const want = Buffer.from(
    createHmac('sha256', secret).update(`${t}.${rawBody}`, 'utf8').digest('hex'),
    'utf8',
  );
  return given.some((v) => {
    const got = Buffer.from(v, 'utf8');
    return got.length === want.length && timingSafeEqual(got, want);
  });
}
