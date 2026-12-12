import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildPolicyContext,
  evaluatePolicy,
  parsePolicySet,
  type PolicyResult,
} from '../src/modules/policy/policy-engine';
import { REFUND_POLICY } from './helpers';

// Runs every template in policies/ against its cases.json, through the same
// engine and context builder a real decision uses. See policies/README.md.

const POLICIES_DIR = join(__dirname, '..', 'policies');

interface Case {
  name: string;
  agent?: string;
  tool: string;
  params: Record<string, unknown>;
  dry_run_supported?: boolean;
  spent_today_minor?: number;
  expect: PolicyResult;
}

interface Template {
  name: string;
  source: string;
  cases: Case[];
}

const templates: Template[] = readdirSync(POLICIES_DIR, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => {
    const dir = join(POLICIES_DIR, entry.name);
    return {
      name: entry.name,
      source: readFileSync(join(dir, `${entry.name}.cedar`), 'utf8'),
      cases: JSON.parse(readFileSync(join(dir, 'cases.json'), 'utf8')) as Case[],
    };
  });

function decide(source: string, c: Case): PolicyResult {
  const agent = c.agent ?? 'example-agent';
  const result = evaluatePolicy(parsePolicySet(source), {
    agent,
    tool: c.tool,
    context: buildPolicyContext(c.params, {
      tool: c.tool,
      agent,
      spentTodayMinor: c.spent_today_minor ?? 0,
    }),
    dryRunSupported: c.dry_run_supported ?? false,
  });
  return { outcome: result.outcome, reasons: [...result.reasons].sort() };
}

const sorted = (expected: PolicyResult): PolicyResult => ({
  outcome: expected.outcome,
  reasons: [...expected.reasons].sort(),
});

describe('policy templates', () => {
  it('has every template, each with a policy, cases and a README', () => {
    expect(templates.map((t) => t.name).sort()).toEqual([
      'access',
      'cloud-spend',
      'code-execution',
      'coding-agents',
      'data-export',
      'email',
      'food-delivery',
      'marketplace',
      'outward',
      'payments',
      'purchases',
      'records',
      'refunds',
      'ride-hailing',
      'screening',
    ]);
    for (const t of templates) {
      expect(existsSync(join(POLICIES_DIR, t.name, 'README.md'))).toBe(true);
      expect(t.cases.length).toBeGreaterThan(0);
    }
  });

  for (const t of templates) {
    describe(t.name, () => {
      it('parses', () => {
        expect(() => parsePolicySet(t.source)).not.toThrow();
      });

      for (const c of t.cases) {
        it(c.name, () => {
          expect(decide(t.source, c)).toEqual(sorted(c.expect));
        });
      }

      // The screening rules read no param, so there is none to leave out.
      it.skipIf(t.name === 'screening')(
        'blocks a request that leaves out a param the policy needs',
        () => {
          expect(t.cases.some((c) => c.expect.reasons.includes('policy_error'))).toBe(
            true,
          );
        },
      );
    });
  }

  it('covers all four outcomes across the library', () => {
    const outcomes = new Set(
      templates.flatMap((t) => t.cases.map((c) => c.expect.outcome)),
    );
    expect([...outcomes].sort()).toEqual(['allow', 'ask_human', 'block', 'dry_run']);
  });

  // A tenant has one live policy set. Templates must combine into one set
  // with no clashing ids, and give the same answers when combined.
  it('combines into one policy set that decides every case the same way', () => {
    const combined = templates.map((t) => t.source).join('\n');
    expect(() => parsePolicySet(combined)).not.toThrow();
    for (const t of templates) {
      for (const c of t.cases) {
        expect(decide(combined, c), `${t.name}: ${c.name}`).toEqual(sorted(c.expect));
      }
    }
  });

  // The refunds template is the reference policy. The seed script and the
  // tests use the same rules, so they must not drift apart.
  it('keeps the refunds template the same as the reference policy', () => {
    const refunds = templates.find((t) => t.name === 'refunds')!;
    expect(parsePolicySet(refunds.source)).toEqual(parsePolicySet(REFUND_POLICY));
  });
});
