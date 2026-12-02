import type { events } from '../../db/schema';
import type { EvidenceEvent } from './verify';

// One events row as it appears in an export and a seal: field names as
// hashed.
export function toEvidenceEvent(r: typeof events.$inferSelect): EvidenceEvent {
  return {
    tenant_id: r.tenantId,
    seq: r.seq,
    type: r.type,
    decision_id: r.decisionId,
    payload: r.payload,
    prev_hash: r.prevHash,
    hash: r.hash,
    created_at: r.createdAt.toISOString(),
    signature: r.signature,
    key_id: r.signingKeyId,
    signature_alg: r.signatureAlg,
  };
}
