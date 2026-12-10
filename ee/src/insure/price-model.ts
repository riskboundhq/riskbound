import type { ToolPolicyLimits } from './policy-limits';

// The risk price port (ADR 0014). A model takes a tenant's exposure,
// controls and record, and returns an indicative yearly figure with a range
// and every factor that made it. It is pure: no database, no clock, no
// network. FactorPriceModel is the first implementation. An insurer's own
// model can be another, and must return the same shape.

export const PRICE_MODEL = Symbol('PRICE_MODEL');

export interface PricingTool {
  tool: string;
  actionType: string;
  // Actions that ran (allowed, or approved by a person) in the window.
  ranActions: number;
  // Money those actions moved, in the pricing currency, in minor units.
  ranAmountMinor: number;
  maxRanMinor: number | null;
  movesMoney: boolean;
  limits: ToolPolicyLimits;
}

export interface PricingWatchPart {
  name: string;
  score: number | null;
  enough: boolean;
}

export interface PricingAgent {
  key: string;
  // Days of data the figures cover: from the first decision in the window,
  // or the whole window. At least 1 when there are decisions.
  historyDays: number;
  requests: number;
  tools: PricingTool[];
  dailySpendCapMinor: number | null;
  ratePerMinute: number | null;
  // 0 to 1. Self-reported by the client (ADR 0010 gaps).
  gatewayShare: number;
  stopControlUses: number;
  // What the organisation recorded as lost through this agent in the
  // window, in the pricing currency (ADR 0043). Recorded by the
  // organisation itself and not audited.
  losses: PricingLosses;
  watch: {
    method: string;
    overall: number | null;
    enough: boolean;
    parts: PricingWatchPart[];
  };
}

export interface PricingLosses {
  count: number;
  // Of those, the ones from actions that never went through Riskbound.
  notChecked: number;
  grossMinor: number;
  recoveredMinor: number;
  netMinor: number;
}

export const NO_LOSSES: PricingLosses = {
  count: 0,
  notChecked: 0,
  grossMinor: 0,
  recoveredMinor: 0,
  netMinor: 0,
};

export interface PricingEvidence {
  // The chain and every signature check out.
  ok: boolean;
  problem: string | null;
  fullySigned: boolean;
  signedEvents: number;
  unsignedEvents: number;
  sealing: {
    enabled: boolean;
    findings: number;
    sealedThroughSeq: number | null;
    unsealedEvents: number;
  };
}

export interface PriceInput {
  currency: string;
  windowDays: number;
  agents: PricingAgent[];
  evidence: PricingEvidence;
  // Amounts left out because they are in another currency. Never converted.
  excludedCurrencies: { currency: string; amountMinor: number; actions: number }[];
}

export interface PriceFactor {
  // A stable machine name, such as "approval" or "watch_autonomy".
  id: string;
  // The same, in words.
  name: string;
  kind: 'base' | 'multiplier';
  scope: 'tool' | 'agent' | 'tenant';
  agent: string | null;
  tool: string | null;
  // The exact inputs the factor used.
  input: Record<string, unknown>;
  // 1 is no effect. Null for a base amount.
  multiplier: number | null;
  // What it added to (or took off) the yearly figure, in minor units.
  effectMinor: number;
  why: string;
}

export interface AgentPrice {
  agent: string;
  baseMinor: number;
  annualMinor: number;
  enoughHistory: boolean;
  // Why there is not enough history, when there is not.
  gaps: string[];
}

export interface PriceResult {
  model: string;
  method: string;
  currency: string;
  // Indicative yearly expected loss, in minor units. Not a premium and not
  // a quote.
  indicativeAnnualMinor: number;
  range: { lowMinor: number; highMinor: number };
  enoughHistory: boolean;
  confidence: 'normal' | 'low';
  baseRates: { source: string; placeholder: boolean; version: string };
  agents: AgentPrice[];
  factors: PriceFactor[];
  notes: string[];
}

export interface RiskPriceModel {
  readonly name: string;
  readonly method: string;
  price(input: PriceInput): PriceResult;
}
