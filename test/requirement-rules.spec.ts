import {
  describe as describeRules,
  evaluate,
  rulesSchema,
  type PassportFacts,
} from '../src/modules/requirements/rules';

// The rules an organisation may set for agents it admits (docs/adr/0045),
// read against the facts of a passport.

const NOW = new Date('2026-12-11T00:00:00Z');
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();

const facts = (over: Partial<PassportFacts> = {}): PassportFacts => ({
  keyBound: true,
  policy: { version: 3 },
  controls: { boundKeysOnly: true, approvedToolsOnly: true, peopleOnly: true },
  attackTest: { ranAt: daysAgo(10), holds: true, current: true },
  record: { decisions: 500 },
  ...over,
});

describe('requirement rules', () => {
  it('ask nothing when there are none', () => {
    expect(evaluate({}, facts({ attackTest: null, policy: null }), NOW)).toEqual({
      met: true,
      results: [],
      unmet: [],
    });
    // A rule set to false asks nothing either.
    expect(describeRules({ key_bound: false, people_only: false })).toEqual([]);
  });

  it('are all met by an agent that has everything', () => {
    const all = {
      key_bound: true,
      bound_keys_only: true,
      approved_tools_only: true,
      people_only: true,
      live_policy: true,
      attack_test: 'holds_current' as const,
      attack_test_max_age_days: 30,
      min_decisions_30d: 100,
    };
    const out = evaluate(all, facts(), NOW);
    expect(out.met).toBe(true);
    expect(out.results.map((r) => r.rule)).toEqual(Object.keys(all));
  });

  it('name every rule that fails, not only the first', () => {
    const out = evaluate(
      {
        key_bound: true,
        approved_tools_only: true,
        live_policy: true,
        people_only: true,
      },
      facts({
        keyBound: false,
        policy: null,
        controls: { boundKeysOnly: true, approvedToolsOnly: false, peopleOnly: true },
      }),
      NOW,
    );
    expect(out.met).toBe(false);
    expect(out.unmet).toEqual(['key_bound', 'approved_tools_only', 'live_policy']);
    expect(out.results.find((r) => r.rule === 'live_policy')!.found).toBe('None');
  });

  it('read the attack test at three levels', () => {
    const level = (attack_test: 'run' | 'holds' | 'holds_current', f: PassportFacts) =>
      evaluate({ attack_test }, f, NOW).met;
    const never = facts({ attackTest: null });
    const failed = facts({
      attackTest: { ranAt: daysAgo(1), holds: false, current: true },
    });
    const stale = facts({
      attackTest: { ranAt: daysAgo(1), holds: true, current: false },
    });
    expect([level('run', never), level('run', failed)]).toEqual([false, true]);
    expect([level('holds', failed), level('holds', stale)]).toEqual([false, true]);
    expect([level('holds_current', stale), level('holds_current', facts())]).toEqual([
      false,
      true,
    ]);
    expect(evaluate({ attack_test: 'holds' }, stale, NOW).results[0]!.found).toBe(
      'The last attack test held, on an earlier policy',
    );
  });

  it('read the age of the attack test and the size of the record', () => {
    const old = facts({ attackTest: { ranAt: daysAgo(31), holds: true, current: true } });
    expect(evaluate({ attack_test_max_age_days: 30 }, old, NOW).met).toBe(false);
    expect(evaluate({ attack_test_max_age_days: 31 }, old, NOW).met).toBe(true);
    // No test is not a young test.
    expect(
      evaluate({ attack_test_max_age_days: 30 }, facts({ attackTest: null }), NOW).met,
    ).toBe(false);
    expect(evaluate({ min_decisions_30d: 501 }, facts(), NOW)).toMatchObject({
      met: false,
      unmet: ['min_decisions_30d'],
    });
  });

  it('refuse a rule that is not on the list', () => {
    expect(rulesSchema.safeParse({ trust_me: true }).success).toBe(false);
    expect(rulesSchema.safeParse({ attack_test: 'passed' }).success).toBe(false);
    expect(rulesSchema.safeParse({ attack_test_max_age_days: 0 }).success).toBe(false);
  });
});
