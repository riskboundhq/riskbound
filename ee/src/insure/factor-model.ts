import { actionTypeOf, type BaseRateTable } from './base-rates';
import { perActionWithoutPerson } from './policy-limits';
import type {
  AgentPrice,
  PriceFactor,
  PriceInput,
  PriceResult,
  PricingAgent,
  PricingEvidence,
  PricingTool,
  RiskPriceModel,
} from './price-model';
import { majorUnits, minorDigits } from '../../../src/common/money';

// An expected-loss factor model (ADR 0014). Pure.
//
// 1. Base: for each tool, the money it moved in a year times the base loss
//    rate for its action type, plus a per-action amount for tools that move
//    no money. The window's figures are scaled to a year.
// 2. Multipliers, each named and shown with its input and effect: tool
//    rules from policy, then the agent's Watch parts and controls, then the
//    tenant's evidence.
// 3. A range around the figure. Narrow with enough history, wide without.
//
// Every number is a placeholder until an insurer sets the base rates and
// the multipliers. A change to any constant here is a new METHOD.

const MODEL_NAME = 'factor';
// v2 reads recorded losses (ADR 0043). v1 had no loss input.
const METHOD = 'factor-v2';

// How many recorded losses give them full weight against the model's own
// figure. Below that the two are blended, by the square root of the share.
export const FULL_WEIGHT_LOSSES = 30;

// Below these an agent does not have enough history, and the range widens.
const MIN_HISTORY_DAYS = 30;
const MIN_REQUESTS = 100;

export const RANGE = {
  normal: { low: 0.75, high: 1.5 },
  sparse: { low: 0.5, high: 3 },
} as const;

const MULTIPLIERS = {
  // Tool rules from policy.
  approvalAboveAmount: 0.8,
  everyActionNeedsPerson: 0.7,
  hardCap: 0.9,
  // Agent limits and controls.
  dailyCap: 0.85,
  noDailyCap: 1.15,
  rateLimit: 0.95,
  noRateLimit: 1.05,
  // Taken off in full when every request comes through the gateway.
  gatewayFull: 0.15,
  stopControlTested: 0.95,
  // Tenant evidence.
  evidenceBroken: 1.25,
  fullySigned: 0.95,
  partlySigned: 0.98,
  sealed: 0.95,
  // A Watch part score of 0 gives the low end, 100 the high end, 50 is 1.
  watchLow: 0.8,
  watchHigh: 1.2,
} as const;

// Watch parts that become multipliers. Reach is already in the exposure,
// and controls are counted one by one below, so neither is counted twice.
const WATCH_MULTIPLIER_PARTS = ['autonomy', 'robustness', 'track_record'] as const;

const PART_NAMES: Record<string, string> = {
  reach: 'Watch reach',
  autonomy: 'Watch autonomy',
  robustness: 'Watch robustness',
  controls: 'Watch controls',
  track_record: 'Watch track record',
};

export function money(minor: number, currency: string): string {
  const digits = minorDigits(currency);
  return `${currency} ${majorUnits(minor, currency).toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

const round = (n: number) => Math.round(n);
const pct = (n: number) => `${Math.round(n * 100)}%`;

export class FactorPriceModel implements RiskPriceModel {
  readonly name = MODEL_NAME;
  readonly method = METHOD;

  constructor(private readonly rates: BaseRateTable) {}

  price(input: PriceInput): PriceResult {
    const factors: PriceFactor[] = [];
    const agents: AgentPrice[] = [];
    const cur = input.currency;
    let total = 0;

    for (const agent of input.agents) {
      const priced = this.priceAgent(agent, cur, factors);
      agents.push(priced);
      total += priced.annualMinor;
    }

    total = this.applyEvidence(total, input.evidence, factors);

    const active = agents.filter((a) => a.baseMinor > 0 || hasRequests(input, a.agent));
    const notes: string[] = [
      'Indicative only. Not a quote, not insurance and not financial advice. Cover is placed by licensed partner insurers.',
      'The figure is base rates times exposure, adjusted by controls and record, and raised where recorded losses run higher. Losses are what the organisation recorded itself. Nobody audited them, and none is assumed or invented.',
      'Recorded losses can raise the figure and never lower it: nobody has checked that every loss was recorded.',
    ];
    if (this.rates.placeholder) {
      notes.push(
        `Base rates are placeholders (${this.rates.version}) until an insurer supplies real ones.`,
      );
    }
    for (const x of input.excludedCurrencies) {
      notes.push(
        `${money(x.amountMinor, x.currency)} over ${x.actions} actions is left out: amounts in other currencies are not converted.`,
      );
    }
    if (active.length === 0) {
      notes.push(
        'Nothing ran in the window, so there is no exposure to price. That is not the same as no risk.',
      );
    }

    const evidenceBroken = !input.evidence.ok;
    const enoughHistory =
      active.length > 0 && active.every((a) => a.enoughHistory) && !evidenceBroken;
    if (!enoughHistory && active.length > 0) {
      notes.push(
        'Not enough history to narrow the figure, so the range is wide. See the gaps for each agent.',
      );
    }
    if (evidenceBroken) {
      notes.push(
        `The evidence does not verify (${input.evidence.problem ?? 'unknown problem'}), so the record behind this figure cannot be relied on.`,
      );
    }
    const band = enoughHistory ? RANGE.normal : RANGE.sparse;

    return {
      model: this.name,
      method: this.method,
      currency: cur,
      indicativeAnnualMinor: total,
      range: { lowMinor: round(total * band.low), highMinor: round(total * band.high) },
      enoughHistory,
      confidence: enoughHistory ? 'normal' : 'low',
      baseRates: {
        source: this.rates.source,
        placeholder: this.rates.placeholder,
        version: this.rates.version,
      },
      agents,
      factors,
      notes,
    };
  }

  private priceAgent(a: PricingAgent, cur: string, factors: PriceFactor[]): AgentPrice {
    const days = Math.max(1, a.historyDays);
    const toYear = 365 / days;
    let agentTotal = 0;
    let base = 0;

    for (const t of a.tools) {
      const toolBase = this.base(a, t, toYear, cur, factors);
      base += toolBase;
      agentTotal += this.applyToolRules(a, t, toolBase, cur, factors);
    }

    const step = (
      id: string,
      name: string,
      multiplier: number,
      input: Record<string, unknown>,
      why: string,
    ) => {
      const next = round(agentTotal * multiplier);
      factors.push({
        id,
        name,
        kind: 'multiplier',
        scope: 'agent',
        agent: a.key,
        tool: null,
        input,
        multiplier,
        effectMinor: next - agentTotal,
        why,
      });
      agentTotal = next;
    };

    // Watch parts.
    const gaps: string[] = [];
    for (const part of a.watch.parts) {
      const name = PART_NAMES[part.name] ?? part.name;
      const input = { score: part.score, enough: part.enough, method: a.watch.method };
      if (part.name === 'reach') {
        step(
          'watch_reach',
          name,
          1,
          input,
          'Not applied: what the agent can touch is already the exposure above.',
        );
      } else if (part.name === 'controls') {
        step(
          'watch_controls',
          name,
          1,
          input,
          'Not applied as one number: each control is counted on its own below.',
        );
      } else if ((WATCH_MULTIPLIER_PARTS as readonly string[]).includes(part.name)) {
        if (!part.enough || part.score === null) {
          gaps.push(`${name} has not enough data.`);
          step(
            `watch_${part.name}`,
            name,
            1,
            input,
            'Not enough data for this part, so no credit and no charge. The range is wider instead.',
          );
        } else {
          const m = watchMultiplier(part.score);
          step(
            `watch_${part.name}`,
            name,
            m,
            input,
            `Score ${part.score} of 100 (higher is riskier) gives ${m.toFixed(2)}: 0 is ${MULTIPLIERS.watchLow}, 50 is 1, 100 is ${MULTIPLIERS.watchHigh}.`,
          );
        }
      }
    }

    // Limits and controls.
    const movesMoney = a.tools.some((t) => t.movesMoney);
    if (movesMoney) {
      if (a.dailySpendCapMinor !== null) {
        step(
          'daily_cap',
          'Daily spending cap',
          MULTIPLIERS.dailyCap,
          { daily_spend_cap_minor: a.dailySpendCapMinor },
          `A daily cap of ${money(a.dailySpendCapMinor, cur)} bounds a bad day.`,
        );
      } else {
        step(
          'daily_cap',
          'Daily spending cap',
          MULTIPLIERS.noDailyCap,
          { daily_spend_cap_minor: null },
          'It moves money with no daily cap, so a bad day has no ceiling.',
        );
      }
    }
    step(
      'rate_limit',
      'Rate limit',
      a.ratePerMinute !== null ? MULTIPLIERS.rateLimit : MULTIPLIERS.noRateLimit,
      { rate_per_minute: a.ratePerMinute },
      a.ratePerMinute !== null
        ? `At most ${a.ratePerMinute} actions a minute slows a runaway agent.`
        : 'No rate limit, so a runaway agent is not slowed.',
    );
    const gw = round4(1 - MULTIPLIERS.gatewayFull * clamp01(a.gatewayShare));
    step(
      'gateway',
      'Gateway coverage',
      gw,
      { gateway_share: round4(a.gatewayShare) },
      `${pct(a.gatewayShare)} of requests came through the gateway, which the agent cannot go around. All of them takes off ${pct(MULTIPLIERS.gatewayFull)}. Reported by the client.`,
    );
    step(
      'stop_controls',
      'Pause, kill and kill switch',
      a.stopControlUses > 0 ? MULTIPLIERS.stopControlTested : 1,
      { stop_control_uses: a.stopControlUses },
      a.stopControlUses > 0
        ? `Used ${a.stopControlUses} time${a.stopControlUses === 1 ? '' : 's'}, so they are known to work.`
        : 'In place but never used, so not shown to work. No credit.',
    );

    // Recorded losses, scaled to a year and weighed against the figure so
    // far. More losses on record get more weight. The result is never
    // below the figure the model reached without them.
    const lost = a.losses;
    if (lost.count > 0) {
      const observed = round(lost.netMinor * toYear);
      const weight = round4(Math.min(1, Math.sqrt(lost.count / FULL_WEIGHT_LOSSES)));
      const blended = round(weight * observed + (1 - weight) * agentTotal);
      const next = Math.max(agentTotal, blended);
      factors.push({
        id: 'loss_experience',
        name: 'Recorded losses',
        kind: 'multiplier',
        scope: 'agent',
        agent: a.key,
        tool: null,
        input: {
          losses: lost.count,
          not_checked: lost.notChecked,
          gross_minor: lost.grossMinor,
          recovered_minor: lost.recoveredMinor,
          net_minor: lost.netMinor,
          observed_annual_minor: observed,
          weight,
          full_weight_at: FULL_WEIGHT_LOSSES,
        },
        multiplier: agentTotal > 0 ? round4(next / agentTotal) : null,
        effectMinor: next - agentTotal,
        why:
          next > agentTotal
            ? `${lost.count} recorded loss${lost.count === 1 ? '' : 'es'}, ${money(lost.netMinor, cur)} after what came back, is ${money(observed, cur)} a year. That is more than the figure so far, and with ${lost.count} on record it gets a weight of ${pct(weight)}.`
            : `${lost.count} recorded loss${lost.count === 1 ? '' : 'es'}, ${money(lost.netMinor, cur)} after what came back, is ${money(observed, cur)} a year. That is not more than the figure so far, so nothing changes. Recorded losses never lower it.`,
      });
      agentTotal = next;
    } else {
      step(
        'loss_experience',
        'Recorded losses',
        1,
        { losses: 0 },
        'No loss is on record for this agent. No credit: nobody has checked that every loss was recorded.',
      );
    }

    if (a.requests > 0) {
      if (a.historyDays < MIN_HISTORY_DAYS) {
        gaps.push(
          `${a.historyDays} day${a.historyDays === 1 ? '' : 's'} of history; needs ${MIN_HISTORY_DAYS}.`,
        );
      }
      if (a.requests < MIN_REQUESTS) {
        gaps.push(
          `${a.requests} request${a.requests === 1 ? '' : 's'}; needs ${MIN_REQUESTS}.`,
        );
      }
    }
    return {
      agent: a.key,
      baseMinor: base,
      annualMinor: agentTotal,
      enoughHistory: a.requests > 0 && gaps.length === 0,
      gaps: a.requests === 0 ? ['No requests in the window.'] : gaps,
    };
  }

  private base(
    a: PricingAgent,
    t: PricingTool,
    toYear: number,
    cur: string,
    factors: PriceFactor[],
  ): number {
    const { type, rate } = actionTypeOf(this.rates, t.tool);
    const yearlyAmount = round(t.ranAmountMinor * toYear);
    const yearlyActions = round(t.ranActions * toYear);
    const fromAmount = round((yearlyAmount * rate.lossRateBps) / 10_000);
    const fromActions = round((yearlyActions * rate.perThousandActionsMinor) / 1000);
    const base = fromAmount + fromActions;
    const parts: string[] = [];
    if (rate.lossRateBps > 0) {
      parts.push(
        `${money(yearlyAmount, cur)} a year moved at ${rate.lossRateBps} bp is ${money(fromAmount, cur)}`,
      );
    }
    if (rate.perThousandActionsMinor > 0) {
      parts.push(
        `${yearlyActions} actions a year at ${money(rate.perThousandActionsMinor, cur)} per 1,000 is ${money(fromActions, cur)}`,
      );
    }
    factors.push({
      id: 'base_rate',
      name: `Base rate: ${type}`,
      kind: 'base',
      scope: 'tool',
      agent: a.key,
      tool: t.tool,
      input: {
        action_type: type,
        loss_rate_bps: rate.lossRateBps,
        per_thousand_actions_minor: rate.perThousandActionsMinor,
        ran_actions: t.ranActions,
        ran_amount_minor: t.ranAmountMinor,
        history_days: a.historyDays,
        yearly_actions: yearlyActions,
        yearly_amount_minor: yearlyAmount,
      },
      multiplier: null,
      effectMinor: base,
      why:
        `${t.ranActions} actions moving ${money(t.ranAmountMinor, cur)} in ${a.historyDays} day${a.historyDays === 1 ? '' : 's'}, scaled to a year. ` +
        (parts.length > 0 ? `${parts.join('; ')}.` : 'The base rate for this type is 0.'),
    });
    return base;
  }

  private applyToolRules(
    a: PricingAgent,
    t: PricingTool,
    base: number,
    cur: string,
    factors: PriceFactor[],
  ): number {
    if (!t.movesMoney) return base;
    let value = base;
    const step = (
      id: string,
      name: string,
      multiplier: number,
      input: Record<string, unknown>,
      why: string,
    ) => {
      const next = round(value * multiplier);
      factors.push({
        id,
        name,
        kind: 'multiplier',
        scope: 'tool',
        agent: a.key,
        tool: t.tool,
        input,
        multiplier,
        effectMinor: next - value,
        why,
      });
      value = next;
    };

    const l = t.limits;
    const withoutPerson = perActionWithoutPerson(l);
    const input = {
      auto_allow: l.autoAllow,
      approval: l.approval,
      hard_cap_minor: l.hardCapMinor,
      rules: l.rules,
    };
    if (withoutPerson === 0) {
      step(
        'approval',
        'Approval in policy',
        MULTIPLIERS.everyActionNeedsPerson,
        input,
        'No rule lets it run without a person, so every action is approved first.',
      );
    } else if (l.autoAllow.upToMinor !== null) {
      step(
        'approval',
        'Approval in policy',
        MULTIPLIERS.approvalAboveAmount,
        input,
        `Runs with no person only up to ${money(l.autoAllow.upToMinor, cur)}. Above that a person approves or it is blocked.`,
      );
    } else {
      step(
        'approval',
        'Approval in policy',
        1,
        input,
        'Any amount runs with no person: no rule found that sends large amounts to a person. No credit.',
      );
    }
    step(
      'hard_cap',
      'Hard cap per action',
      l.hardCapMinor !== null ? MULTIPLIERS.hardCap : 1,
      input,
      l.hardCapMinor !== null
        ? `A forbid rule stops any single action over ${money(l.hardCapMinor, cur)}, even with approval.`
        : 'No plain forbid on the amount, so no single-action ceiling. No credit.',
    );
    return value;
  }

  private applyEvidence(
    total: number,
    e: PricingEvidence,
    factors: PriceFactor[],
  ): number {
    let value = total;
    const step = (
      id: string,
      name: string,
      multiplier: number,
      input: Record<string, unknown>,
      why: string,
    ) => {
      const next = round(value * multiplier);
      factors.push({
        id,
        name,
        kind: 'multiplier',
        scope: 'tenant',
        agent: null,
        tool: null,
        input,
        multiplier,
        effectMinor: next - value,
        why,
      });
      value = next;
    };

    step(
      'evidence_chain',
      'Evidence chain verifies',
      e.ok ? 1 : MULTIPLIERS.evidenceBroken,
      { ok: e.ok, problem: e.problem },
      e.ok
        ? 'The hash chain and every signature check out. No charge.'
        : `The record does not verify (${e.problem ?? 'unknown'}), so it cannot be relied on.`,
    );
    const signed = e.fullySigned
      ? MULTIPLIERS.fullySigned
      : e.signedEvents > 0
        ? MULTIPLIERS.partlySigned
        : 1;
    step(
      'evidence_signed',
      'Signed evidence',
      e.ok ? signed : 1,
      { signed_events: e.signedEvents, unsigned_events: e.unsignedEvents },
      !e.ok
        ? 'No credit while the record does not verify.'
        : e.fullySigned
          ? 'Every event is signed, so an outside party can check it with a public key.'
          : e.signedEvents > 0
            ? `${e.unsignedEvents} older events are unsigned; the rest are signed.`
            : 'Events are not signed, so only our database vouches for them.',
    );
    const sealed =
      e.ok &&
      e.sealing.enabled &&
      e.sealing.findings === 0 &&
      e.sealing.sealedThroughSeq !== null;
    step(
      'evidence_sealed',
      'Sealed evidence',
      sealed ? MULTIPLIERS.sealed : 1,
      e.sealing,
      sealed
        ? `Sealed to write-once storage through event ${e.sealing.sealedThroughSeq}; ${e.sealing.unsealedEvents} newer events wait for the next seal.`
        : e.sealing.enabled
          ? 'Sealing is on but nothing is sealed yet, or a seal does not match. No credit.'
          : 'Sealing is off, so the newest events could be deleted without a trace. No credit.',
    );
    return value;
  }
}

export function watchMultiplier(score: number): number {
  const s = Math.max(0, Math.min(100, score)) / 100;
  return round4(
    MULTIPLIERS.watchLow + (MULTIPLIERS.watchHigh - MULTIPLIERS.watchLow) * s,
  );
}

function hasRequests(input: PriceInput, agent: string): boolean {
  return (input.agents.find((a) => a.key === agent)?.requests ?? 0) > 0;
}

const clamp01 = (n: number) => Math.max(0, Math.min(1, n));
const round4 = (n: number) => Math.round(n * 10_000) / 10_000;
