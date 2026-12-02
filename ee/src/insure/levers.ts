import { money } from './factor-model';
import type {
  PriceInput,
  PricingAgent,
  PricingTool,
  RiskPriceModel,
} from './price-model';

// What would lower the figure. Each lever is one change to the input,
// priced again with the same model, so the saving is exactly what the
// model says and works for any model behind the port. Pure. See ADR 0014.

export interface Lever {
  id: string;
  // What to do, in words.
  action: string;
  agent: string | null;
  tool: string | null;
  // The setting the change stands for, for a UI or a script.
  change: Record<string, unknown>;
  savingMinor: number;
  newAnnualMinor: number;
}

// The default threshold to suggest for approvals, in minor units: 500.00.
const SUGGESTED_APPROVAL_MINOR = 50_000;

export function levers(model: RiskPriceModel, input: PriceInput): Lever[] {
  const current = model.price(input).indicativeAnnualMinor;
  const cur = input.currency;
  const out: Lever[] = [];
  const tryLever = (
    lever: Omit<Lever, 'savingMinor' | 'newAnnualMinor'>,
    changed: PriceInput,
  ) => {
    const next = model.price(changed).indicativeAnnualMinor;
    if (next < current) {
      out.push({ ...lever, savingMinor: current - next, newAnnualMinor: next });
    }
  };

  for (const a of input.agents) {
    if (a.requests === 0) continue;
    for (const t of a.tools.filter((x) => x.movesMoney)) {
      if (t.limits.autoAllow.allowed && t.limits.autoAllow.upToMinor === null) {
        const threshold = suggestedApproval(t);
        tryLever(
          {
            id: `approval:${a.key}:${t.tool}`,
            action: `Require approval over ${money(threshold, cur)} on ${t.tool} for ${a.key}`,
            agent: a.key,
            tool: t.tool,
            change: { policy: 'act_with_approval', above_minor: threshold },
          },
          withTool(input, a.key, t.tool, (x) => ({
            ...x,
            limits: {
              ...x.limits,
              autoAllow: { allowed: true, upToMinor: threshold },
              approval: { allowed: true, upToMinor: x.limits.approval.upToMinor },
            },
          })),
        );
      }
      if (t.limits.hardCapMinor === null) {
        const cap = niceUp(Math.max(t.maxRanMinor ?? 0, SUGGESTED_APPROVAL_MINOR) * 2);
        tryLever(
          {
            id: `hard_cap:${a.key}:${t.tool}`,
            action: `Add a hard cap: forbid ${t.tool} over ${money(cap, cur)} for any single action`,
            agent: a.key,
            tool: t.tool,
            change: { policy: 'forbid', above_minor: cap },
          },
          withTool(input, a.key, t.tool, (x) => ({
            ...x,
            limits: { ...x.limits, hardCapMinor: cap },
          })),
        );
      }
    }

    const movesMoney = a.tools.some((t) => t.movesMoney);
    if (movesMoney && a.dailySpendCapMinor === null) {
      const days = Math.max(1, a.historyDays);
      const perDay = a.tools.reduce((s, t) => s + t.ranAmountMinor, 0) / days;
      const cap = niceUp(Math.max(perDay * 2, SUGGESTED_APPROVAL_MINOR));
      tryLever(
        {
          id: `daily_cap:${a.key}`,
          action: `Set a daily spending cap of ${money(cap, cur)} on ${a.key}`,
          agent: a.key,
          tool: null,
          change: { daily_spend_cap_minor: cap },
        },
        withAgent(input, a.key, (x) => ({ ...x, dailySpendCapMinor: cap })),
      );
    }
    if (a.ratePerMinute === null) {
      tryLever(
        {
          id: `rate_limit:${a.key}`,
          action: `Set a rate limit on ${a.key}, for example 30 actions a minute`,
          agent: a.key,
          tool: null,
          change: { rate_per_minute: 30 },
        },
        withAgent(input, a.key, (x) => ({ ...x, ratePerMinute: 30 })),
      );
    }
    if (a.gatewayShare < 1) {
      tryLever(
        {
          id: `gateway:${a.key}`,
          action: `Route every ${a.key} tool call through the gateway`,
          agent: a.key,
          tool: null,
          change: { gateway_share: 1 },
        },
        withAgent(input, a.key, (x) => ({ ...x, gatewayShare: 1 })),
      );
    }
    if (a.stopControlUses === 0) {
      tryLever(
        {
          id: `stop_controls:${a.key}`,
          action: `Test the stop controls: pause ${a.key} and resume it once, so they are shown to work`,
          agent: a.key,
          tool: null,
          change: { stop_control_uses: 1 },
        },
        withAgent(input, a.key, (x) => ({ ...x, stopControlUses: 1 })),
      );
    }
  }

  const e = input.evidence;
  if (e.ok && !(e.sealing.enabled && e.sealing.sealedThroughSeq !== null)) {
    tryLever(
      {
        id: 'evidence_sealed',
        action: 'Turn on evidence sealing to write-once storage',
        agent: null,
        tool: null,
        change: { evidence_sealer: 's3' },
      },
      {
        ...input,
        evidence: {
          ...e,
          sealing: { ...e.sealing, enabled: true, findings: 0, sealedThroughSeq: 1 },
        },
      },
    );
  }

  return out.sort((x, y) => y.savingMinor - x.savingMinor || x.id.localeCompare(y.id));
}

// Half the largest amount it moved, rounded, but never above 500.00.
function suggestedApproval(t: PricingTool): number {
  const max = t.maxRanMinor ?? 0;
  if (max <= 0 || max > SUGGESTED_APPROVAL_MINOR) return SUGGESTED_APPROVAL_MINOR;
  return Math.max(100, niceDown(max / 2));
}

function withAgent(
  input: PriceInput,
  key: string,
  f: (a: PricingAgent) => PricingAgent,
): PriceInput {
  return { ...input, agents: input.agents.map((a) => (a.key === key ? f(a) : a)) };
}

function withTool(
  input: PriceInput,
  key: string,
  tool: string,
  f: (t: PricingTool) => PricingTool,
): PriceInput {
  return withAgent(input, key, (a) => ({
    ...a,
    tools: a.tools.map((t) => (t.tool === tool ? f(t) : t)),
  }));
}

// Rounds to one or two leading digits: 1, 2, 5 or 10 times a power of ten.
export function niceUp(n: number): number {
  if (n <= 0) return 0;
  const p = 10 ** Math.floor(Math.log10(n));
  for (const s of [1, 2, 5, 10]) if (s * p >= n) return s * p;
  return 10 * p;
}

export function niceDown(n: number): number {
  if (n <= 0) return 0;
  const p = 10 ** Math.floor(Math.log10(n));
  for (const s of [10, 5, 2, 1]) if (s * p <= n) return s * p;
  return p;
}
