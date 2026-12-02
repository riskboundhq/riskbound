import { createHash } from 'node:crypto';
import { canonicalJson } from '../../common/hash';
import type { SignatureAlgorithm } from '../../db/schema';
import type { ControlEvidence, ControlStatus } from './controls';
import type { TenantEvidence } from './evidence-collector';
import type { ControlId, Coverage, Framework } from './types';

// The shape of a standards report and of the signed pack. See docs/adr/0013
// and scripts/verify-standards-pack.ts, which checks a pack on its own.

export const PACK_FORMAT = 'riskbound-standards-pack-v1';

export const DISCLAIMER =
  'This is a mapping of Riskbound controls and records to a framework, to help an audit or review. It is not a certification, an attestation or legal advice. Coverage is our reading of the framework and covers only actions that go through Riskbound. Where we are unsure, the item says so.';

// What the records show for one framework item, from its controls.
//   backed:         every control shows activity in the window.
//   partly_backed:  some do.
//   no_activity:    none do: they are off or nothing happened.
//   failing:        a check of one of its controls fails now.
//   not_applicable: Riskbound does not cover the item.
export type EvidenceStatus =
  'backed' | 'partly_backed' | 'no_activity' | 'failing' | 'not_applicable';

export interface ItemReport {
  id: string;
  ref: string | null;
  title: string;
  group: string;
  coverage: Coverage;
  controls: ControlId[];
  why: string;
  gaps: string | null;
  unsure: string | null;
  evidenceStatus: EvidenceStatus;
}

export interface StandardsReport {
  format: typeof PACK_FORMAT;
  disclaimer: string;
  framework: {
    id: string;
    name: string;
    publisher: string;
    edition: string;
    source: string;
    catalogVersion: string;
    scope: string;
  };
  tenantId: string;
  generatedAt: string;
  window: { from: string; to: string; days: number };
  summary: {
    items: number;
    coverage: Record<Coverage, number>;
    evidence: Record<EvidenceStatus, number>;
  };
  // Each control any item names, with its evidence, once.
  controls: (ControlEvidence & { name: string; what: string; where: string })[];
  items: ItemReport[];
  // Ties the pack to the signed event log: the head of the chain when the
  // pack was made, and what checking the whole log found. Check the export
  // with scripts/verify-evidence.ts and compare its last event.
  evidenceLog: TenantEvidence['verify'] & { seals: TenantEvidence['seals'] };
}

export interface PackSignature {
  signedMessage: string;
  // Hex SHA-256 of the canonical JSON of `pack`. Its 32 bytes are signed.
  digestSha256: string;
  algorithm: SignatureAlgorithm;
  keyId: string;
  // Base64.
  signature: string;
  // The server's copy, for comparison. Check with a key you got some other
  // way.
  publicKeyPem: string;
}

export interface SignedPack {
  pack: StandardsReport;
  // Null only when this server signs nothing (EVIDENCE_SIGNER=none).
  signature: PackSignature | null;
}

export const SIGNED_MESSAGE =
  'the 32 bytes of the SHA-256 of the canonical JSON of pack (keys sorted at every level)';

export function packDigest(pack: StandardsReport): Buffer {
  return createHash('sha256').update(canonicalJson(pack), 'utf8').digest();
}

export function itemEvidenceStatus(
  coverage: Coverage,
  statuses: ControlStatus[],
): EvidenceStatus {
  if (coverage === 'none') return 'not_applicable';
  if (statuses.includes('failing')) return 'failing';
  const inUse = statuses.filter((s) => s === 'in_use').length;
  if (inUse === 0) return 'no_activity';
  return inUse === statuses.length ? 'backed' : 'partly_backed';
}

export function frameworkInfo(f: Framework): StandardsReport['framework'] {
  return {
    id: f.id,
    name: f.name,
    publisher: f.publisher,
    edition: f.edition,
    source: f.source,
    catalogVersion: f.catalogVersion,
    scope: f.scope,
  };
}
