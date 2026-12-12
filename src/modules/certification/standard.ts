// The Riskbound standard for an organisation that runs AI agents
// (docs/adr/0049). A fixed list of criteria, each read from the
// organisation's own state. Pure: no database, no clock of its own.
//
// It is Riskbound's own standard. It says how an organisation has set
// Riskbound up and that it uses it. It is not an audit by anyone outside,
// and it is not a statement about any law.

export const STANDARD = 'RB-1';
// How old the attack test may be, and how many actions Riskbound must have
// checked in the last thirty days.
export const TEST_MAX_AGE_DAYS = 90;
export const MIN_DECISIONS_30D = 100;

export const CRITERIA = [
  'live_policy',
  'attack_test_holds',
  'attack_test_current',
  'attack_test_recent',
  'bound_keys_only',
  'approved_tools_only',
  'people_only',
  'in_use',
] as const;
export type CriterionId = (typeof CRITERIA)[number];

// What each criterion asks, in words. Shown on the public page of the
// standard, on a certificate and in the dashboard.
export const ASKS: Record<CriterionId, string> = {
  live_policy:
    'A policy is live, so every action an agent asks about is decided by a rule',
  attack_test_holds: 'The last attack test held: no check that must pass failed',
  attack_test_current: 'The live policy is still the one that attack test tried',
  attack_test_recent: `That attack test was run in the last ${TEST_MAX_AGE_DAYS} days`,
  bound_keys_only:
    'Only agent keys bound to their agent are accepted, so the agent named in a decision is the one its key proves',
  approved_tools_only: 'Agents are offered approved tools only',
  people_only:
    'People sign in to the dashboard as themselves, and a shared admin key does not',
  in_use: `Riskbound checked at least ${MIN_DECISIONS_30D} actions in the last 30 days`,
};

// What the criteria read.
export interface Facts {
  policyVersion: number | null;
  attackTest: { ranAt: string; holds: boolean; policyVersion: number | null } | null;
  boundKeysOnly: boolean;
  approvedToolsOnly: boolean;
  peopleOnly: boolean;
  decisions30d: number;
}

export interface CriterionResult {
  id: CriterionId;
  asks: string;
  // What was found, in a few words.
  found: string;
  met: boolean;
}

const yes = (v: boolean) => (v ? 'Yes' : 'No');

// Reads the facts against the standard. Every criterion is worked out, so
// the answer names all that fail and not only the first.
export function evaluate(
  facts: Facts,
  now: Date,
): { met: boolean; results: CriterionResult[]; failing: CriterionId[] } {
  const test = facts.attackTest;
  const ageDays = test
    ? Math.max(0, Math.floor((now.getTime() - Date.parse(test.ranAt)) / 86_400_000))
    : null;
  const found: Record<CriterionId, { found: string; met: boolean }> = {
    live_policy: {
      found:
        facts.policyVersion === null
          ? 'No policy is live'
          : `Version ${facts.policyVersion}`,
      met: facts.policyVersion !== null,
    },
    attack_test_holds: {
      found: !test
        ? 'No attack test has been run'
        : test.holds
          ? 'It held'
          : 'It did not hold',
      met: test?.holds === true,
    },
    attack_test_current: {
      found: !test
        ? 'No attack test has been run'
        : test.policyVersion !== null && test.policyVersion === facts.policyVersion
          ? 'The same policy'
          : 'The policy changed since the test',
      met:
        test !== null &&
        test.policyVersion !== null &&
        test.policyVersion === facts.policyVersion,
    },
    attack_test_recent: {
      found:
        ageDays === null
          ? 'No attack test has been run'
          : `${ageDays} ${ageDays === 1 ? 'day' : 'days'} ago`,
      met: ageDays !== null && ageDays <= TEST_MAX_AGE_DAYS,
    },
    bound_keys_only: { found: yes(facts.boundKeysOnly), met: facts.boundKeysOnly },
    approved_tools_only: {
      found: yes(facts.approvedToolsOnly),
      met: facts.approvedToolsOnly,
    },
    people_only: { found: yes(facts.peopleOnly), met: facts.peopleOnly },
    in_use: {
      found: `${facts.decisions30d} ${facts.decisions30d === 1 ? 'action' : 'actions'}`,
      met: facts.decisions30d >= MIN_DECISIONS_30D,
    },
  };
  const results = CRITERIA.map((id) => ({ id, asks: ASKS[id], ...found[id] }));
  const failing = results.filter((r) => !r.met).map((r) => r.id);
  return { met: failing.length === 0, results, failing };
}
