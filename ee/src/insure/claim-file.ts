import { createPublicKey } from 'node:crypto';
import {
  hashEvidenceEvent,
  verifySignature,
  type EvidenceEvent,
} from '../../../src/modules/evidence/verify';
import type { SignatureAlgorithm } from '../../../src/modules/evidence/signer';
import type { ClaimCheck, ClaimStatus, CoverStatus } from '../db/schema';
import { verifyPack, type PackProblem, type SignedPack } from './pack';

// The claim file (docs/adr/0044): one JSON document with a claim, the terms
// it is made under, the loss, the action as Riskbound recorded it, and the
// signed events about that action. Signed whole by the server's evidence
// signer, and each event inside carries its own signature, so a provider
// can check both without asking Riskbound.

export const CLAIM_FILE_FORMAT = 'riskbound-claim-file';
export const CLAIM_FILE_VERSION = '1';

export const CLAIM_DISCLAIMER =
  'Riskbound does not decide a claim, does not pay one and does not carry risk. This file says what the signed record shows against the terms a person recorded. The loss is what the organisation recorded itself and nobody has audited it. Whether to pay is for the provider named in the terms.';

export const HOW_TO_CHECK =
  'Check the signature over the file with the public key you got some other way (GET /v1/events/keys, or from the organisation). Then, for each event, hash its fields with its prev_hash and compare with its hash, and check its signature over that hash. That proves each event is as it was signed. It does not prove no other event exists: for that, ask for the full evidence export and check the chain.';

export interface ClaimFile {
  format: typeof CLAIM_FILE_FORMAT;
  version: typeof CLAIM_FILE_VERSION;
  generated_at: string;
  tenant_id: string;
  disclaimer: string;
  how_to_check: string;
  claim: {
    id: string;
    status: ClaimStatus;
    currency: string;
    claimed_minor: number;
    agreed_minor: number | null;
    paid_minor: number | null;
    provider_reference: string | null;
    opened_at: string;
    opened_by: string;
    submitted_at: string | null;
    submitted_by: string | null;
    decided_at: string | null;
    decided_by: string | null;
    paid_at: string | null;
    paid_by: string | null;
  };
  // Whether the record supports the claim under the terms, check by check.
  supported: boolean;
  checks: ClaimCheck[];
  cover: {
    id: string;
    status: CoverStatus;
    terms: Record<string, unknown>;
    terms_digest: string | null;
    in_force: { from: string; to: string } | null;
    activated_by: string | null;
  };
  loss: {
    id: string;
    kind: string;
    amount_minor: number;
    recovered_minor: number;
    net_minor: number;
    currency: string;
    occurred_at: string;
    status: string;
    recorded_at: string;
    recorded_by: string;
    // Said in every file: who the figure comes from.
    source: string;
  };
  action: {
    decision_id: string;
    agent: string;
    tool: string;
    amount_minor: number | null;
    currency: string | null;
    outcome: string;
    status: string;
    reasons: string[];
    policy_version: number | null;
    via: string | null;
    // Whether the agent's name was proven by its key. Null for a decision
    // made before that was recorded.
    agent_proven: boolean | null;
    decided_at: string;
  };
  // Every event on the record about this action, as signed. The first holds
  // the action's parameters as the agent sent them.
  events: EvidenceEvent[];
  keys: { key_id: string; algorithm: SignatureAlgorithm; public_key_pem: string }[];
  // The whole record, checked when the file was made.
  record: {
    ok: boolean;
    events_checked: number;
    problem: string | null;
    fully_signed: boolean;
    sealing: boolean;
  };
}

export type ClaimFileProblem = PackProblem | 'event_changed' | 'event_bad_signature';

export interface ClaimFileCheck {
  ok: boolean;
  problem: ClaimFileProblem | null;
  digest: string;
  events: {
    checked: number;
    // Events with no signature: written before signing was on.
    unsigned: number;
    // The sequence numbers of events that do not check.
    bad: number[];
  };
}

// Checks a claim file with no database. Pass the public key you got some
// other way: the keys inside the file only prove the file matches itself.
export function verifyClaimFile(
  signed: SignedPack<ClaimFile>,
  publicKeyPem?: string,
): ClaimFileCheck {
  const whole = verifyPack(signed, publicKeyPem);
  const bad: number[] = [];
  let unsigned = 0;
  let firstProblem: ClaimFileProblem | null = null;
  const file = signed.pack;
  for (const e of file.events ?? []) {
    if (hashEvidenceEvent(e, e.prev_hash) !== e.hash) {
      bad.push(e.seq);
      firstProblem ??= 'event_changed';
      continue;
    }
    if (!e.signature || !e.signature_alg) {
      unsigned += 1;
      continue;
    }
    const pem =
      publicKeyPem ?? file.keys.find((k) => k.key_id === e.key_id)?.public_key_pem;
    let ok = false;
    try {
      ok =
        Boolean(pem) &&
        verifySignature(e.signature_alg, createPublicKey(pem!), e.hash, e.signature);
    } catch {
      ok = false;
    }
    if (!ok) {
      bad.push(e.seq);
      firstProblem ??= 'event_bad_signature';
    }
  }
  const problem = whole.problem ?? firstProblem;
  return {
    ok: problem === null,
    problem,
    digest: whole.digest,
    events: { checked: (file.events ?? []).length, unsigned, bad },
  };
}
