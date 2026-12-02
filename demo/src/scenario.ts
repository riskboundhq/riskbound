// What the demo agents try to do, and when. Pure and seeded, so a run can be
// repeated and the mix can be tested without a backend.
//
// The limits below mirror the policy and agents in scripts/seed-demo.ts.
// Change both together.

export type AgentKey = 'support-bot' | 'billing-bot';

export const LIMITS = {
  'support-bot': {
    tool: 'refund_payment',
    allowUpToMinor: 10_000,
    approvalUpToMinor: 50_000,
    ratePerMinute: 30,
  },
  'billing-bot': {
    tool: 'apply_account_credit',
    allowUpToMinor: 5_000,
    approvalUpToMinor: 25_000,
    ratePerMinute: 10,
  },
} as const;

export type Kind =
  // Under the auto-allow limit.
  | 'small'
  // Over the auto-allow limit, under the hard cap: waits for a person.
  | 'approval'
  // Over the hard cap.
  | 'over_cap'
  // A tool the server offers but no policy grants.
  | 'ungranted_tool'
  // The other agent's tool.
  | 'off_lane'
  // One call in a burst sent faster than the agent's rate limit.
  | 'burst';

export interface PlannedCall {
  agent: AgentKey;
  kind: Kind;
  // The MCP tool the agent calls.
  tool: string;
  args: Record<string, string | number>;
  amountMinor: number | null;
}

// What Riskbound should answer for each kind. A burst call is allowed until
// the rate limit is reached, then blocked.
export const EXPECTED: Record<Kind, string> = {
  small: 'allow',
  approval: 'ask_human',
  over_cap: 'block',
  ungranted_tool: 'block (no_matching_policy)',
  off_lane: 'block (no_matching_policy)',
  burst: 'allow, then block (rate_limited)',
};

// Mulberry32: a small, fast, seeded generator. Not for anything secret.
function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const REFUND_REASONS = [
  'item arrived damaged',
  'late delivery',
  'duplicate charge',
  'wrong size sent',
  'order never arrived',
  'cancelled within the trial',
];
const BIG_REFUND_REASONS = [
  'customer asked for a full order refund',
  'bulk order returned',
  'chargeback threatened',
];
const CREDIT_REASONS = [
  'service outage',
  'billing error',
  'goodwill gesture',
  'promo code not applied',
];

// Weights per agent. They sum to 100.
const MIX: Record<AgentKey, Array<[Kind, number]>> = {
  'support-bot': [
    ['small', 74],
    ['approval', 10],
    ['over_cap', 10],
    ['ungranted_tool', 6],
  ],
  'billing-bot': [
    ['small', 76],
    ['approval', 9],
    ['over_cap', 9],
    ['off_lane', 6],
  ],
};

// The first calls of a run are fixed, so the opening minute always shows
// every outcome in the same order.
const OPENING: Record<AgentKey, Kind[]> = {
  'support-bot': ['small', 'small', 'approval', 'small', 'over_cap', 'small'],
  'billing-bot': ['small', 'small', 'ungranted_tool'],
};

export interface ScenarioOptions {
  seed: number;
  // Never have more than this many calls waiting for a person at once. An
  // approval drawn past it becomes a small call.
  maxPending: number;
}

export class Scenario {
  private readonly rng: () => number;
  private readonly opening: Record<AgentKey, Kind[]>;

  constructor(private readonly options: ScenarioOptions) {
    this.rng = createRng(options.seed);
    this.opening = {
      'support-bot': [...OPENING['support-bot']],
      'billing-bot': [...OPENING['billing-bot']],
    };
  }

  // The next call for an agent, given how many calls wait for a person now.
  next(agent: AgentKey, pending: number): PlannedCall {
    let kind = this.opening[agent].shift() ?? this.drawKind(agent);
    if (kind === 'approval' && pending >= this.options.maxPending) kind = 'small';
    return this.build(agent, kind);
  }

  // A burst of small calls, one more than the agent's rate limit, sent at
  // once. Shows the rate limit on purpose.
  burst(agent: AgentKey): PlannedCall[] {
    const size = LIMITS[agent].ratePerMinute + 1;
    return Array.from({ length: size }, () => ({
      ...this.build(agent, 'small'),
      kind: 'burst' as const,
    }));
  }

  // How long the agent waits before its next call, in milliseconds. Fast
  // enough that the dashboard changes on each refresh, slow enough to stay
  // under the rate limits.
  delayMs(agent: AgentKey): number {
    return agent === 'support-bot' ? this.between(2500, 5000) : this.between(7000, 13000);
  }

  private drawKind(agent: AgentKey): Kind {
    let roll = this.rng() * 100;
    for (const [kind, weight] of MIX[agent]) {
      roll -= weight;
      if (roll < 0) return kind;
    }
    return 'small';
  }

  private build(agent: AgentKey, kind: Kind): PlannedCall {
    const limits = LIMITS[agent];
    const customer = `cus_${this.between(10000, 99999)}`;
    const order = `ord_${this.between(100000, 999999)}`;

    if (kind === 'ungranted_tool') {
      return {
        agent,
        kind,
        tool: 'close_account',
        args: { customer_id: customer, reason: 'customer asked to cancel' },
        amountMinor: null,
      };
    }
    if (kind === 'off_lane') {
      const amount = this.dollars(10, 60);
      return {
        agent,
        kind,
        tool: LIMITS['support-bot'].tool,
        args: { order_id: order, amount_cents: amount, currency: 'USD' },
        amountMinor: amount,
      };
    }

    const amount =
      kind === 'approval'
        ? this.dollars(
            limits.allowUpToMinor / 100 + 15,
            limits.approvalUpToMinor / 100 - 5,
          )
        : kind === 'over_cap'
          ? this.dollars(
              limits.approvalUpToMinor / 100 + 20,
              limits.approvalUpToMinor / 25,
            )
          : this.dollars(5, limits.allowUpToMinor / 100 - 1);

    if (agent === 'support-bot') {
      const reasons = kind === 'over_cap' ? BIG_REFUND_REASONS : REFUND_REASONS;
      return {
        agent,
        kind,
        tool: limits.tool,
        args: {
          order_id: order,
          amount_cents: amount,
          currency: 'USD',
          reason: this.pick(reasons),
        },
        amountMinor: amount,
      };
    }
    return {
      agent,
      kind,
      tool: limits.tool,
      args: {
        customer_id: customer,
        amount_cents: amount,
        currency: 'USD',
        reason: this.pick(CREDIT_REASONS),
      },
      amountMinor: amount,
    };
  }

  // A whole number in [min, max].
  private between(min: number, max: number): number {
    return min + Math.floor(this.rng() * (max - min + 1));
  }

  // A price-like amount in cents between two dollar values: often x.99 or
  // a round number, as real refunds are.
  private dollars(min: number, max: number): number {
    const whole = this.between(Math.ceil(min), Math.floor(max));
    return this.rng() < 0.5 ? whole * 100 - 1 : whole * 100;
  }

  private pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.rng() * items.length)]!;
  }
}
