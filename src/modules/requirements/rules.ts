import { z } from 'zod';

// What an organisation may require of an outside agent (docs/adr/0045).
// A fixed list of rules, each read against the agent's passport. A rule
// that is absent or false asks nothing.
//
// The passport is passed in as the few fields the rules read, so this file
// depends on nothing else and the same rules can be worked out anywhere.

export const ATTACK_TEST_LEVELS = ['run', 'holds', 'holds_current'] as const;
export type AttackTestLevel = (typeof ATTACK_TEST_LEVELS)[number];

export const rulesSchema = z
  .object({
    // The passport was asked for with a key that acts for this agent only.
    key_bound: z.boolean().optional(),
    // The agent's organisation refuses keys that are not bound to an agent.
    bound_keys_only: z.boolean().optional(),
    // It lets agents use approved tools only.
    approved_tools_only: z.boolean().optional(),
    // Its dashboard is for people who sign in as themselves.
    people_only: z.boolean().optional(),
    // It has a policy live.
    live_policy: z.boolean().optional(),
    // Its last attack test: it ran one, it held, or it held and the live
    // policy is still the one that was tested.
    attack_test: z.enum(ATTACK_TEST_LEVELS).optional(),
    // The attack test is no older than this many days.
    attack_test_max_age_days: z.number().int().min(1).max(730).optional(),
    // The agent asked for at least this many actions in the last 30 days.
    min_decisions_30d: z.number().int().min(1).max(1_000_000).optional(),
  })
  .strict();
export type Rules = z.infer<typeof rulesSchema>;

// The fields of a passport the rules read.
export interface PassportFacts {
  keyBound: boolean;
  policy: { version: number } | null;
  controls: { boundKeysOnly: boolean; approvedToolsOnly: boolean; peopleOnly: boolean };
  attackTest: { ranAt: string; holds: boolean; current: boolean } | null;
  record: { decisions: number };
}

export interface RuleResult {
  rule: keyof Rules;
  // What is asked, and what the passport says, in words.
  asks: string;
  found: string;
  met: boolean;
}

const yes = (v: boolean) => (v ? 'Yes' : 'No');

const TEST_ASKS: Record<AttackTestLevel, string> = {
  run: 'The organisation has run an attack test',
  holds: 'Its last attack test held: no check that must pass failed',
  holds_current:
    'Its last attack test held, and its live policy is still the one that was tested',
};

// What the rules ask, one line for each, in a fixed order. For a page a
// supplier reads.
export function describe(rules: Rules): { rule: keyof Rules; asks: string }[] {
  const out: { rule: keyof Rules; asks: string }[] = [];
  if (rules.key_bound) {
    out.push({
      rule: 'key_bound',
      asks: 'The passport was asked for with a key that acts for this agent only',
    });
  }
  if (rules.bound_keys_only) {
    out.push({
      rule: 'bound_keys_only',
      asks: 'The organisation refuses agent keys that are not bound to an agent',
    });
  }
  if (rules.approved_tools_only) {
    out.push({
      rule: 'approved_tools_only',
      asks: 'The organisation lets its agents use approved tools only',
    });
  }
  if (rules.people_only) {
    out.push({
      rule: 'people_only',
      asks: 'People sign in to its dashboard as themselves, not with a shared key',
    });
  }
  if (rules.live_policy) {
    out.push({ rule: 'live_policy', asks: 'The organisation has a policy live' });
  }
  if (rules.attack_test) {
    out.push({ rule: 'attack_test', asks: TEST_ASKS[rules.attack_test] });
  }
  if (rules.attack_test_max_age_days) {
    out.push({
      rule: 'attack_test_max_age_days',
      asks: `Its last attack test is no more than ${rules.attack_test_max_age_days} ${rules.attack_test_max_age_days === 1 ? 'day' : 'days'} old`,
    });
  }
  if (rules.min_decisions_30d) {
    out.push({
      rule: 'min_decisions_30d',
      asks: `The agent asked Riskbound about at least ${rules.min_decisions_30d} ${rules.min_decisions_30d === 1 ? 'action' : 'actions'} in the last 30 days`,
    });
  }
  return out;
}

// Reads a passport against the rules. Every rule is worked out, so the
// answer names all that fail and not only the first.
export function evaluate(
  rules: Rules,
  passport: PassportFacts,
  now: Date,
): { met: boolean; results: RuleResult[]; unmet: (keyof Rules)[] } {
  const test = passport.attackTest;
  const ageDays = test
    ? Math.max(0, Math.floor((now.getTime() - Date.parse(test.ranAt)) / 86_400_000))
    : null;
  const results: RuleResult[] = describe(rules).map(({ rule, asks }) => {
    switch (rule) {
      case 'key_bound':
        return { rule, asks, found: yes(passport.keyBound), met: passport.keyBound };
      case 'bound_keys_only':
        return {
          rule,
          asks,
          found: yes(passport.controls.boundKeysOnly),
          met: passport.controls.boundKeysOnly,
        };
      case 'approved_tools_only':
        return {
          rule,
          asks,
          found: yes(passport.controls.approvedToolsOnly),
          met: passport.controls.approvedToolsOnly,
        };
      case 'people_only':
        return {
          rule,
          asks,
          found: yes(passport.controls.peopleOnly),
          met: passport.controls.peopleOnly,
        };
      case 'live_policy':
        return {
          rule,
          asks,
          found: passport.policy ? `Version ${passport.policy.version} is live` : 'None',
          met: passport.policy !== null,
        };
      case 'attack_test': {
        const level = rules.attack_test!;
        const met =
          test !== null &&
          (level === 'run' || test.holds) &&
          (level !== 'holds_current' || test.current);
        const found = !test
          ? 'No attack test was run'
          : !test.holds
            ? 'The last attack test did not hold'
            : test.current
              ? 'The last attack test held, on the live policy'
              : 'The last attack test held, on an earlier policy';
        return { rule, asks, found, met };
      }
      case 'attack_test_max_age_days':
        return {
          rule,
          asks,
          found: ageDays === null ? 'No attack test was run' : `${ageDays} days old`,
          met: ageDays !== null && ageDays <= rules.attack_test_max_age_days!,
        };
      case 'min_decisions_30d':
        return {
          rule,
          asks,
          found: `${passport.record.decisions} actions`,
          met: passport.record.decisions >= rules.min_decisions_30d!,
        };
    }
  });
  const unmet = results.filter((r) => !r.met).map((r) => r.rule);
  return { met: unmet.length === 0, results, unmet };
}
