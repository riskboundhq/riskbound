import { createPublicKey, verify, type KeyObject } from 'node:crypto';
import { canonicalJson, sha256 } from '../../common/hash';
import type { SealProblem } from './sealing';
import type { SignatureAlgorithm, SigningPublicKey } from './signer';

// Checks a tenant's evidence: the hash chain and every signature. Pure
// functions over exported events, with no database. The standalone verifier
// in scripts/verify-evidence.ts does the same checks on its own, so an
// outside party does not have to trust this code. See docs/adr/0007.

export const GENESIS_HASH = '0'.repeat(64);

// How far an event's time may fall outside its key's window, and how far
// back in time one event may be from an earlier one. Covers clock skew
// between servers, a rolling deploy where the old key signs for a short
// while after the new one is registered, and a decision whose time is taken
// a moment before it waits for the tenant lock. See docs/adr/0007.
export const KEY_WINDOW_GRACE_MS = 15 * 60 * 1000;

// A public key with the period it was in use, from signing_keys. Without a
// window, a key verifies events of any date.
export interface KnownSigningKey extends SigningPublicKey {
  firstUsedAt?: string;
  retiredAt?: string | null;
}

// One event as it appears in an export: field names as hashed.
export interface EvidenceEvent {
  tenant_id: string;
  seq: number;
  type: string;
  decision_id: string | null;
  payload: Record<string, unknown>;
  prev_hash: string;
  hash: string;
  created_at: string;
  signature: string | null;
  key_id: string | null;
  signature_alg: SignatureAlgorithm | null;
}

export type EvidenceProblem =
  // The chain does not add up: an event was edited, removed or reordered.
  | 'chain'
  // A signature does not match the event's hash.
  | 'bad_signature'
  // Signed with a key the checker was not given.
  | 'unknown_key'
  // An unsigned event after a signed one: a signature was stripped, or
  // signing was turned off.
  | 'unsigned_after_signed'
  // Signed by a known key, but dated outside the time that key was in use:
  // what a leaked retired key would produce.
  | 'key_outside_window'
  // Dated well before an earlier event. Events are appended in time order,
  // so this is a backdated event, perhaps to fit a retired key's window.
  | 'time_out_of_order'
  // Seal problems, from the comparison with the seals (Enterprise). See
  // src/modules/evidence/sealing.ts and docs/adr/0009.
  | SealProblem;

export interface EvidenceReport {
  // True when the chain is intact and every signature that should be there
  // is there and valid. Unsigned events from before signing do not make this
  // false; `fullySigned` says whether there are any.
  ok: boolean;
  checked: number;
  // The first event with a problem, and what the problem is.
  brokenAtSeq: number | null;
  problem: EvidenceProblem | null;
  chain: { ok: boolean; brokenAtSeq: number | null };
  signatures: {
    signed: number;
    unsigned: number;
    invalid: number;
    // Of the invalid ones, how many were dated outside their key's window.
    outsideKeyWindow: number;
    firstInvalidSeq: number | null;
    // Unsigned events before the first signed one were written before
    // signing was turned on. They are reported, not hidden.
    legacyUnsignedThroughSeq: number | null;
    keyIds: string[];
  };
  fullySigned: boolean;
}

export function hashEvidenceEvent(e: EvidenceEvent, prevHash: string): string {
  return sha256(
    canonicalJson({
      tenant_id: e.tenant_id,
      seq: e.seq,
      type: e.type,
      decision_id: e.decision_id,
      payload: e.payload,
      prev_hash: prevHash,
      created_at: e.created_at,
    }),
  );
}

export function verifySignature(
  algorithm: SignatureAlgorithm,
  publicKey: KeyObject,
  hashHex: string,
  signatureBase64: string,
): boolean {
  try {
    const message = Buffer.from(hashHex, 'hex');
    const signature = Buffer.from(signatureBase64, 'base64');
    if (algorithm === 'ed25519') {
      return (
        publicKey.asymmetricKeyType === 'ed25519' &&
        verify(null, message, publicKey, signature)
      );
    }
    if (algorithm === 'ecdsa-p256-sha256') {
      return (
        publicKey.asymmetricKeyType === 'ec' &&
        publicKey.asymmetricKeyDetails?.namedCurve === 'prime256v1' &&
        verify('sha256', message, publicKey, signature)
      );
    }
    return false;
  } catch {
    return false;
  }
}

// Events must be in sequence order, all from one tenant.
export function verifyEvidence(
  events: EvidenceEvent[],
  keys: KnownSigningKey[],
): EvidenceReport {
  const byId = new Map(
    keys.map((k) => [
      k.keyId,
      {
        algorithm: k.algorithm,
        key: createPublicKey(k.publicKeyPem),
        from: k.firstUsedAt ? Date.parse(k.firstUsedAt) - KEY_WINDOW_GRACE_MS : -Infinity,
        until: k.retiredAt ? Date.parse(k.retiredAt) + KEY_WINDOW_GRACE_MS : Infinity,
      },
    ]),
  );

  const first: { seq: number | null; problem: EvidenceProblem | null } = {
    seq: null,
    problem: null,
  };
  const flag = (seq: number, problem: EvidenceProblem) => {
    if (first.seq === null) {
      first.seq = seq;
      first.problem = problem;
    }
  };

  let chainBrokenAt: number | null = null;
  let prevHash = GENESIS_HASH;
  let expectedSeq = 1;
  let signed = 0;
  let unsigned = 0;
  let invalid = 0;
  let outsideKeyWindow = 0;
  let latestTime = -Infinity;
  let firstInvalidSeq: number | null = null;
  let legacyUnsignedThroughSeq: number | null = null;
  const keyIds = new Set<string>();

  for (const e of events) {
    // Chain. After the first break the rest cannot be trusted to line up,
    // so only the first break is reported.
    if (chainBrokenAt === null) {
      const recomputed = hashEvidenceEvent(e, prevHash);
      if (e.seq !== expectedSeq || e.prev_hash !== prevHash || e.hash !== recomputed) {
        chainBrokenAt = e.seq;
        flag(e.seq, 'chain');
      }
    }
    prevHash = e.hash;
    expectedSeq += 1;

    const time = Date.parse(e.created_at);
    if (time < latestTime - KEY_WINDOW_GRACE_MS) flag(e.seq, 'time_out_of_order');
    latestTime = Math.max(latestTime, time);

    // Signature, over the hash the event carries. If the hash was changed
    // to match edited content, the signature no longer fits it.
    if (!e.signature) {
      unsigned += 1;
      if (signed === 0) legacyUnsignedThroughSeq = e.seq;
      else flag(e.seq, 'unsigned_after_signed');
      continue;
    }
    signed += 1;
    if (e.key_id) keyIds.add(e.key_id);
    const known = e.key_id ? byId.get(e.key_id) : undefined;
    if (!known) {
      invalid += 1;
      firstInvalidSeq ??= e.seq;
      flag(e.seq, 'unknown_key');
      continue;
    }
    if (time < known.from || time > known.until) {
      invalid += 1;
      outsideKeyWindow += 1;
      firstInvalidSeq ??= e.seq;
      flag(e.seq, 'key_outside_window');
      continue;
    }
    const valid =
      e.signature_alg === known.algorithm &&
      verifySignature(known.algorithm, known.key, e.hash, e.signature);
    if (!valid) {
      invalid += 1;
      firstInvalidSeq ??= e.seq;
      flag(e.seq, 'bad_signature');
    }
  }

  return {
    ok: first.seq === null,
    checked: events.length,
    brokenAtSeq: first.seq,
    problem: first.problem,
    chain: { ok: chainBrokenAt === null, brokenAtSeq: chainBrokenAt },
    signatures: {
      signed,
      unsigned,
      invalid,
      outsideKeyWindow,
      firstInvalidSeq,
      legacyUnsignedThroughSeq,
      keyIds: [...keyIds].sort(),
    },
    fullySigned: events.length > 0 && unsigned === 0,
  };
}
