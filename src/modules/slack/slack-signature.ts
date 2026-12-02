import { createHmac, timingSafeEqual } from 'node:crypto';

// Slack signs every request it sends: HMAC-SHA256 over "v0:<timestamp>:<raw
// body>" with the app's signing secret, sent as "v0=<hex>". A request older
// than five minutes is refused, so a captured one cannot be replayed later.
// https://api.slack.com/authentication/verifying-requests-from-slack

const MAX_SKEW_SECONDS = 5 * 60;

export function slackSignature(secret: string, timestamp: string, rawBody: string) {
  return (
    'v0=' +
    createHmac('sha256', secret).update(`v0:${timestamp}:${rawBody}`).digest('hex')
  );
}

export function verifySlackSignature(args: {
  secret: string;
  timestamp: string | undefined;
  signature: string | undefined;
  rawBody: string;
  now: Date;
}): boolean {
  const { secret, timestamp, signature, rawBody, now } = args;
  if (!timestamp || !signature || !/^\d+$/.test(timestamp)) return false;
  const age = Math.abs(now.getTime() / 1000 - Number(timestamp));
  if (age > MAX_SKEW_SECONDS) return false;
  const expected = Buffer.from(slackSignature(secret, timestamp, rawBody));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}
