import "server-only";
import { callApi } from "@/lib/api";

// Cover and claims for the dashboard (ADR 0044). Enterprise: commercial
// licence, see ee/LICENSE. Copied into dashboard/lib/ee/ at build time by
// dashboard/scripts/ee-overlay.mjs.

export type CoverStatus = "draft" | "active" | "ended";

// Copied from ee/src/insure/cover.service.ts in the backend.
export interface Cover {
  id: string;
  name: string;
  provider: string;
  providerReference: string | null;
  agent: string;
  tool: string;
  currency: string;
  perActionLimitMinor: number;
  termLimitMinor: number;
  excessMinor: number;
  feeBps: number;
  requiresProvenAgent: boolean;
  requiresGateway: boolean;
  claimDays: number;
  startsAt: string;
  endsAt: string;
  status: CoverStatus;
  inForce: { from: string; to: string } | null;
  termsDigest: string | null;
  createdBy: string;
  activatedBy: string | null;
  endedBy: string | null;
  usedMinor: number;
  leftMinor: number;
}

export type ClaimStatus = "open" | "submitted" | "accepted" | "declined" | "paid" | "withdrawn";

export interface ClaimCheck {
  check: string;
  passed: boolean;
  detail: string;
}

// Copied from ee/src/insure/claims.service.ts in the backend.
export interface Claim {
  id: string;
  coverId: string;
  coverName: string;
  provider: string;
  lossId: string;
  decisionId: string;
  agent: string;
  tool: string;
  status: ClaimStatus;
  supported: boolean;
  checks: ClaimCheck[];
  currency: string;
  claimedMinor: number;
  agreedMinor: number | null;
  paidMinor: number | null;
  providerReference: string | null;
  note: string | null;
  openedAt: string;
  openedBy: string;
}

export interface CoverTerms {
  name: string;
  provider: string;
  provider_reference?: string;
  agent: string;
  tool: string;
  currency: string;
  per_action_limit_minor: number;
  term_limit_minor: number;
  excess_minor: number;
  fee_bps: number;
  requires_proven_agent: boolean;
  requires_gateway: boolean;
  claim_days: number;
  starts_at: string;
  ends_at: string;
}

const post = <T>(path: string, body: unknown) => callApi<T>(path, { method: "POST", body });
const id = encodeURIComponent;

export const coverApi = {
  covers: () => callApi<{ covers: Cover[]; disclaimer: string }>("/v1/insure/covers"),
  claims: () => callApi<{ claims: Claim[] }>("/v1/insure/claims?limit=200").then((r) => r.claims),
  create: (terms: CoverTerms, actor: string) =>
    post<Cover>("/v1/insure/covers", { ...terms, actor }),
  activate: (cover: string, reference: string | undefined, actor: string) =>
    post<Cover>(`/v1/insure/covers/${id(cover)}/activate`, {
      provider_reference: reference,
      actor,
    }),
  end: (cover: string, actor: string) =>
    post<Cover>(`/v1/insure/covers/${id(cover)}/end`, { actor }),
  openClaim: (lossId: string, note: string | undefined, actor: string) =>
    post<Claim>("/v1/insure/claims", { loss_id: lossId, note, actor }),
  submitClaim: (claim: string, actor: string) =>
    post<Claim>(`/v1/insure/claims/${id(claim)}/submit`, { actor }),
  withdrawClaim: (claim: string, actor: string) =>
    post<Claim>(`/v1/insure/claims/${id(claim)}/withdraw`, { actor }),
  decideClaim: (
    claim: string,
    answer: { answer: "accepted" | "declined"; agreedMinor?: number; reference: string },
    actor: string,
  ) =>
    post<Claim>(`/v1/insure/claims/${id(claim)}/decide`, {
      answer: answer.answer,
      agreed_minor: answer.agreedMinor,
      provider_reference: answer.reference,
      actor,
    }),
  paidClaim: (claim: string, paidMinor: number | undefined, actor: string) =>
    post<Claim>(`/v1/insure/claims/${id(claim)}/paid`, { paid_minor: paidMinor, actor }),
};
