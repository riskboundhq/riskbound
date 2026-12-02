import "server-only";
import { callApi } from "@/lib/api";
import type { Band, OutcomeCounts } from "@/lib/types";

// Insure for the dashboard. Enterprise: commercial licence, see ee/LICENSE.
// Copied into dashboard/lib/ee/ at build time by
// dashboard/scripts/ee-overlay.mjs.

export const insureApi = {
  exposure: (windowDays: number) =>
    callApi<Exposure>(`/v1/insure/exposure?window_days=${windowDays}`),
  price: (windowDays: number) =>
    callApi<PriceSummary>(`/v1/insure/price?window_days=${windowDays}`),
};

// Insure (Phase 6, Enterprise). Copied from ee/src/insure/ in the backend.
export interface ToolPolicyLimits {
  tool: string;
  autoAllow: { allowed: boolean; upToMinor: number | null };
  approval: { allowed: boolean; upToMinor: number | null };
  hardCapMinor: number | null;
  rules: string[];
}

export interface ToolExposure {
  tool: string;
  actionType: string;
  requests: number;
  outcomes: OutcomeCounts;
  movesMoney: boolean;
  moved: { currency: string; totalMinor: number; maxMinor: number; actions: number }[];
  ranActions: number;
  asked: { currency: string; totalMinor: number; maxMinor: number; count: number }[];
  policy: ToolPolicyLimits;
  perActionWithoutPersonMinor: number | null;
  perActionAtMostMinor: number | null;
}

export interface AgentExposure {
  key: string;
  name: string | null;
  registered: boolean;
  status: string;
  tools: ToolExposure[];
  money: {
    dailySpendCapMinor: number | null;
    yearlyCeilingMinor: number | null;
    perActionWithoutPersonMinor: number | null;
    perActionAtMostMinor: number | null;
  };
  volumes: {
    requests: number;
    historyDays: number;
    outcomes: OutcomeCounts;
    results: { executed: number; failed: number };
    via: { sdk: number; gateway: number; direct: number };
    firstSeenAt: string | null;
    lastSeenAt: string | null;
  };
  incidents: {
    blocked: { policy: number; control: number; error: number };
    failed: number;
    rejected: number;
    expired: number;
    stopControlUses: number;
  };
  controls: {
    ratePerMinute: number | null;
    dailySpendCapMinor: number | null;
    gatewayShare: number;
    approvalsAsked: number;
    policyCoveredTools: string[];
    policyUncoveredTools: string[];
  };
  watch: {
    method: string;
    overall: number | null;
    band: Band | null;
    missing: string[];
    parts: { name: string; score: number | null; enough: boolean; weight: number }[];
  };
}

export interface Exposure {
  window: { start: string; end: string; days: number };
  currency: string;
  policyVersion: number | null;
  agents: AgentExposure[];
}

export interface PriceFactor {
  id: string;
  name: string;
  kind: "base" | "multiplier";
  scope: "tool" | "agent" | "tenant";
  agent: string | null;
  tool: string | null;
  input: Record<string, unknown>;
  multiplier: number | null;
  effectMinor: number;
  why: string;
}

export interface PriceResult {
  model: string;
  method: string;
  currency: string;
  indicativeAnnualMinor: number;
  range: { lowMinor: number; highMinor: number };
  enoughHistory: boolean;
  confidence: "normal" | "low";
  baseRates: { source: string; placeholder: boolean; version: string };
  agents: {
    agent: string;
    baseMinor: number;
    annualMinor: number;
    enoughHistory: boolean;
    gaps: string[];
  }[];
  factors: PriceFactor[];
  notes: string[];
}

export interface Lever {
  id: string;
  action: string;
  agent: string | null;
  tool: string | null;
  change: Record<string, unknown>;
  savingMinor: number;
  newAnnualMinor: number;
}

export interface PriceSummary {
  window: { start: string; end: string; days: number };
  disclaimer: string;
  price: PriceResult;
  levers: Lever[];
  generatedAt: string;
}
