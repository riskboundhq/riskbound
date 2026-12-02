// The Enterprise licence key (docs/adr/0020). A licence is a signed token:
//
//   rbl1.<payload>.<signature>
//
// <payload> is base64url JSON, <signature> is an Ed25519 signature of the
// ASCII bytes "rbl1.<payload>", both base64url without padding. It is
// checked offline, against the public keys below, and needs no network.
//
// The private key that signs licences never leaves the vendor. The public
// keys ship in this file so anyone can see how a licence is checked; that is
// the point of an open core. Changing this file to accept another key is
// possible, as it is with any source you can read, and is forbidden by the
// licence in ee/LICENSE.

import { createPublicKey, verify, type KeyObject } from 'node:crypto';

export const LICENCE_PREFIX = 'rbl1';

// Key id -> SPKI PEM. Add a new key before signing with it; keep old ones
// while licences signed with them are still valid.
export const LICENCE_PUBLIC_KEYS: Readonly<Record<string, string>> = {
  'rbl-2026-1': `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAuXgXoeiLYKAiaerh+RNL8/fDsYb9S1nFhFmnzoXDRX4=
-----END PUBLIC KEY-----`,
};

export interface LicencePayload {
  v: 1;
  // Which public key verifies it.
  kid: string;
  // Who the licence is for, as it should appear in logs.
  sub: string;
  edition: 'enterprise';
  // The Enterprise features it covers. Recorded for audit; today every
  // Enterprise feature loads together (docs/adr/0018).
  features: string[];
  // ISO 8601 times.
  iat: string;
  exp: string;
}

export type LicenceCheck =
  { ok: true; payload: LicencePayload } | { ok: false; reason: string };

const B64URL = /^[A-Za-z0-9_-]+$/;

function decodeJson(part: string): unknown {
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
}

function isPayload(value: unknown): value is LicencePayload {
  if (typeof value !== 'object' || value === null) return false;
  const p = value as Record<string, unknown>;
  return (
    p.v === 1 &&
    typeof p.kid === 'string' &&
    typeof p.sub === 'string' &&
    p.sub.length > 0 &&
    typeof p.edition === 'string' &&
    Array.isArray(p.features) &&
    p.features.every((f) => typeof f === 'string') &&
    typeof p.iat === 'string' &&
    typeof p.exp === 'string'
  );
}

// Checks a licence. Never throws, and never puts the licence itself in a
// reason, so reasons are safe to log.
export function checkLicence(
  token: string,
  now: Date = new Date(),
  keys: Readonly<Record<string, string | KeyObject>> = LICENCE_PUBLIC_KEYS,
): LicenceCheck {
  const parts = token.trim().split('.');
  if (parts.length !== 3 || parts[0] !== LICENCE_PREFIX) {
    return {
      ok: false,
      reason: 'the licence is not in the rbl1.<payload>.<signature> format',
    };
  }
  const payloadPart = parts[1] ?? '';
  const signaturePart = parts[2] ?? '';
  if (!B64URL.test(payloadPart) || !B64URL.test(signaturePart)) {
    return { ok: false, reason: 'the licence has characters a licence never has' };
  }

  let payload: unknown;
  try {
    payload = decodeJson(payloadPart);
  } catch {
    return { ok: false, reason: 'the licence payload is not readable' };
  }
  if (!isPayload(payload)) {
    return { ok: false, reason: 'the licence payload is missing required fields' };
  }

  const key = keys[payload.kid];
  if (!key) {
    return {
      ok: false,
      reason: `the licence was signed with an unknown key (${payload.kid})`,
    };
  }
  let valid = false;
  try {
    const publicKey = typeof key === 'string' ? createPublicKey(key) : key;
    valid = verify(
      null,
      Buffer.from(`${LICENCE_PREFIX}.${payloadPart}`, 'ascii'),
      publicKey,
      Buffer.from(signaturePart, 'base64url'),
    );
  } catch {
    valid = false;
  }
  if (!valid) {
    return { ok: false, reason: 'the licence signature does not verify' };
  }

  if (payload.edition !== 'enterprise') {
    return {
      ok: false,
      reason: `the licence is for the ${payload.edition} edition, not enterprise`,
    };
  }
  const issued = Date.parse(payload.iat);
  const expires = Date.parse(payload.exp);
  if (Number.isNaN(issued) || Number.isNaN(expires)) {
    return { ok: false, reason: 'the licence dates are not valid' };
  }
  if (now.getTime() < issued) {
    return { ok: false, reason: `the licence is not valid until ${payload.iat}` };
  }
  if (now.getTime() >= expires) {
    return {
      ok: false,
      reason: `the licence for ${payload.sub} expired on ${payload.exp}`,
    };
  }
  return { ok: true, payload };
}
