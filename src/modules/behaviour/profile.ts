// The behaviour model (docs/adr/0021). Pure functions: no database, no
// clock. A profile is what one agent normally does; an assessment says how
// a new action differs from it. Neither decides anything: the assessment
// goes into the policy context and the policy decides.
//
// A change to a weight, a threshold or a minimum is a new METHOD, so saved
// assessments stay comparable.

export const METHOD = 'b2';

// Below these counts the model says nothing about that part.
export const MIN_DECISIONS = 20;
const MIN_AMOUNTS = 10;
const MIN_FOR_HOURS = 100;
const MIN_FOR_RARE = 50;

// A text field with at most this many distinct values, each this short, is
// treated as a category (currency, region, role). Longer or more varied
// text (an email body, an order id) is not.
const MAX_CATEGORY_VALUES = 20;
const MAX_CATEGORY_LENGTH = 40;

// The weight of each signal. A score of 60 or more is meant to be worth a
// person's attention on its own, so a signal that is a strong sign by
// itself (a tool never used) carries 60, and one that is suspicious (a new
// field or a new value, an odd hour) carries 30 to 40, reaching 60 with
// any second signal. Amounts and bursts are graded by how far they are
// from normal: see gradedWeight. Tuned against scripts/evaluate-behaviour.ts.
export const WEIGHTS = {
  novel_tool: 60,
  rare_tool: 15,
  new_field: 40,
  new_value: 40,
  unusual_hour: 30,
  unusual_day: 30,
} as const;

export const SIGNAL_CODES = [
  'novel_tool',
  'rare_tool',
  'amount_above_usual',
  'amount_above_max',
  'amount_far_above_usual',
  'new_field',
  'new_value',
  'unusual_hour',
  'unusual_day',
  'burst',
] as const;
export type SignalCode = (typeof SIGNAL_CODES)[number];

// A weight that grows with the log of how far a value is past its normal
// limit: `from` at the limit, `per` more for each doubling, at most 90.
// For amounts the limit is the usual high, so 1.5x is 35 (worth a look),
// 3x is 60 (worth a person) and 10x or more is 90.
export function gradedWeight(ratio: number, from: number, per: number): number {
  return Math.min(90, Math.max(from, Math.round(from + per * Math.log2(ratio))));
}

export type Band = 'low' | 'medium' | 'high';

// One past decision, as much of it as the model reads.
export interface PastAction {
  tool: string;
  params: Record<string, unknown>;
  amountMinor: number | null;
  at: Date;
}

export interface AmountStats {
  n: number;
  median: number;
  p95: number;
  max: number;
}

export interface ToolProfile {
  count: number;
  share: number;
  fields: string[];
  // Field -> the values seen, for fields that behave like categories.
  categories: Record<string, string[]>;
  amount: AmountStats | null;
}

export interface Profile {
  method: string;
  learnedFrom: number;
  window: { from: string | null; to: string | null };
  tools: Record<string, ToolProfile>;
  // Actions per UTC hour of the day, 24 entries.
  hours: number[];
  // Actions per UTC day of the week, Sunday first, 7 entries.
  days: number[];
  // Actions in a busy hour: the 95th percentile of hourly counts, over the
  // hours in which the agent acted at all.
  busyHour: number;
}

export interface Signal {
  code: SignalCode;
  weight: number;
  detail: string;
}

export interface Assessment {
  method: string;
  // False until the agent has enough history.
  learned: boolean;
  // False when the profile could not be read; the decision goes on.
  available: boolean;
  score: number;
  band: Band;
  signals: Signal[];
  learnedFrom: number;
}

// ---- Learning

export function buildProfile(actions: readonly PastAction[]): Profile {
  const tools: Record<string, ToolProfile> = {};
  const fieldsSeen = new Map<string, Set<string>>();
  const valuesSeen = new Map<string, Map<string, Set<string>>>();
  const notCategory = new Map<string, Set<string>>();
  const amounts = new Map<string, number[]>();
  const hours = new Array<number>(24).fill(0);
  const days = new Array<number>(7).fill(0);
  const perHour = new Map<number, number>();
  let from: Date | null = null;
  let to: Date | null = null;

  for (const a of actions) {
    const t = (tools[a.tool] ??= {
      count: 0,
      share: 0,
      fields: [],
      categories: {},
      amount: null,
    });
    t.count += 1;

    const fields = fieldsSeen.get(a.tool) ?? new Set<string>();
    const values = valuesSeen.get(a.tool) ?? new Map<string, Set<string>>();
    const notCategories = notCategory.get(a.tool) ?? new Set<string>();
    for (const [key, value] of Object.entries(a.params)) {
      fields.add(key);
      if (typeof value === 'string' && value.length <= MAX_CATEGORY_LENGTH) {
        const seen = values.get(key) ?? new Set<string>();
        seen.add(value);
        values.set(key, seen);
      } else if (value !== null && value !== undefined) {
        // A field that is sometimes long text or not text is not a category.
        notCategories.add(key);
      }
    }
    fieldsSeen.set(a.tool, fields);
    valuesSeen.set(a.tool, values);
    notCategory.set(a.tool, notCategories);

    if (a.amountMinor !== null) {
      const list = amounts.get(a.tool) ?? [];
      list.push(a.amountMinor);
      amounts.set(a.tool, list);
    }

    hours[a.at.getUTCHours()]! += 1;
    days[a.at.getUTCDay()]! += 1;
    const bucket = Math.floor(a.at.getTime() / 3_600_000);
    perHour.set(bucket, (perHour.get(bucket) ?? 0) + 1);
    if (!from || a.at < from) from = a.at;
    if (!to || a.at > to) to = a.at;
  }

  const total = actions.length;
  for (const [name, t] of Object.entries(tools)) {
    t.share = total ? t.count / total : 0;
    t.fields = [...(fieldsSeen.get(name) ?? [])].sort();
    const excluded = notCategory.get(name) ?? new Set<string>();
    for (const [field, seen] of valuesSeen.get(name) ?? []) {
      // A category's values repeat: an id that is new each time never is one.
      const repeats = t.count >= MIN_DECISIONS && seen.size * 3 <= t.count;
      if (!excluded.has(field) && seen.size <= MAX_CATEGORY_VALUES && repeats) {
        t.categories[field] = [...seen].sort();
      }
    }
    const list = amounts.get(name);
    if (list && list.length > 0) t.amount = amountStats(list);
  }

  return {
    method: METHOD,
    learnedFrom: total,
    window: { from: from?.toISOString() ?? null, to: to?.toISOString() ?? null },
    tools,
    hours,
    days,
    busyHour: percentile([...perHour.values()], 0.95),
  };
}

function amountStats(values: number[]): AmountStats {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    n: sorted.length,
    median: percentileSorted(sorted, 0.5),
    p95: percentileSorted(sorted, 0.95),
    max: sorted[sorted.length - 1]!,
  };
}

function percentile(values: number[], q: number): number {
  if (values.length === 0) return 0;
  return percentileSorted(
    [...values].sort((a, b) => a - b),
    q,
  );
}

// Nearest rank: always a value that occurred, so it can be shown as is.
function percentileSorted(sorted: number[], q: number): number {
  const rank = Math.max(1, Math.ceil(q * sorted.length));
  return sorted[rank - 1]!;
}

// ---- Assessing one action

export interface NewAction {
  tool: string;
  params: Record<string, unknown>;
  amountMinor: number | null;
  at: Date;
  // The agent's actions in the hour before this one.
  lastHourCount: number;
}

export function assess(profile: Profile, action: NewAction): Assessment {
  if (profile.learnedFrom < MIN_DECISIONS) {
    return {
      method: METHOD,
      learned: false,
      available: true,
      score: 0,
      band: 'low',
      signals: [],
      learnedFrom: profile.learnedFrom,
    };
  }

  const signals: Signal[] = [];
  const add = (code: SignalCode, detail: string, weight: number) =>
    signals.push({ code, weight, detail });

  const tool = profile.tools[action.tool];
  if (!tool) {
    add('novel_tool', `First use of ${action.tool} by this agent.`, WEIGHTS.novel_tool);
  } else {
    if (profile.learnedFrom >= MIN_FOR_RARE && tool.share < 0.02) {
      add(
        'rare_tool',
        `${action.tool} is ${pct(tool.share)} of this agent's actions.`,
        WEIGHTS.rare_tool,
      );
    }

    const amount = tool.amount;
    if (
      action.amountMinor !== null &&
      amount &&
      amount.n >= MIN_AMOUNTS &&
      action.amountMinor > amount.p95
    ) {
      // One amount signal, weighted by how far past the usual high it is.
      const times = action.amountMinor / Math.max(1, amount.p95);
      const weight = gradedWeight(times, 20, 25);
      if (times > 3) {
        add(
          'amount_far_above_usual',
          `Amount ${action.amountMinor} is ${ratio(action.amountMinor, amount.p95)} its usual high (${amount.p95}).`,
          weight,
        );
      } else if (action.amountMinor > amount.max) {
        add(
          'amount_above_max',
          `Amount ${action.amountMinor} is above its largest so far (${amount.max}).`,
          weight,
        );
      } else {
        add(
          'amount_above_usual',
          `Amount ${action.amountMinor} is above its usual high (${amount.p95}).`,
          weight,
        );
      }
    }

    const known = new Set(tool.fields);
    const newFields = Object.keys(action.params).filter((k) => !known.has(k));
    if (newFields.length > 0) {
      add(
        'new_field',
        `New field${newFields.length > 1 ? 's' : ''} for ${action.tool}: ${newFields.join(', ')}.`,
        WEIGHTS.new_field,
      );
    }

    const newValues = Object.entries(tool.categories)
      .filter(([field, seen]) => {
        const value = action.params[field];
        return typeof value === 'string' && !seen.includes(value);
      })
      .map(([field]) => `${field} "${String(action.params[field])}"`);
    if (newValues.length > 0) {
      add('new_value', `New value: ${newValues.join(', ')}.`, WEIGHTS.new_value);
    }
  }

  if (profile.learnedFrom >= MIN_FOR_HOURS) {
    const hour = action.at.getUTCHours();
    if (profile.hours[hour]! / profile.learnedFrom < 0.01) {
      add(
        'unusual_hour',
        `This agent rarely acts at ${String(hour).padStart(2, '0')}:00 UTC.`,
        WEIGHTS.unusual_hour,
      );
    }
    const weekday = action.at.getUTCDay();
    if (profile.days[weekday]! / profile.learnedFrom < 0.01) {
      add(
        'unusual_day',
        `This agent rarely acts on ${DAY_NAMES[weekday]}s.`,
        WEIGHTS.unusual_day,
      );
    }
  }

  // A burst is over twice a busy hour (and over 10), weighted by how far
  // over: 50 at the line, 60 at about 1.6 times it, 90 at about 6 times.
  const burstAt = Math.max(10, profile.busyHour * 2);
  if (action.lastHourCount > burstAt) {
    add(
      'burst',
      `${action.lastHourCount} actions in the last hour; a busy hour is about ${profile.busyHour}.`,
      gradedWeight(action.lastHourCount / burstAt, 50, 15),
    );
  }

  const score = Math.min(
    100,
    signals.reduce((sum, s) => sum + s.weight, 0),
  );
  return {
    method: METHOD,
    learned: true,
    available: true,
    score,
    band: bandOf(score),
    signals,
    learnedFrom: profile.learnedFrom,
  };
}

// The assessment when the profile could not be read. Score 0: the brain
// adds nothing, and the policy decides as if it were not there.
export function unavailable(): Assessment {
  return {
    method: METHOD,
    learned: false,
    available: false,
    score: 0,
    band: 'low',
    signals: [],
    learnedFrom: 0,
  };
}

export function bandOf(score: number): Band {
  if (score >= 60) return 'high';
  if (score >= 30) return 'medium';
  return 'low';
}

// What a policy sees as context.behaviour. Always the same keys, so a
// policy that reads one never errors.
export function toPolicyContext(
  a: Assessment,
): Record<string, boolean | number | string> {
  const flags = Object.fromEntries(
    SIGNAL_CODES.map((code) => [code, a.signals.some((s) => s.code === code)]),
  );
  return {
    learned: a.learned,
    available: a.available,
    score: a.score,
    band: a.band,
    ...flags,
  };
}

const DAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];

const pct = (share: number) => `${Math.round(share * 1000) / 10}%`;
const ratio = (a: number, b: number) =>
  b > 0 ? `${Math.round((a / b) * 10) / 10}x` : 'many times';
