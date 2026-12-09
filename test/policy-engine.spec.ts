import {
  evaluatePolicy,
  parsePolicySet,
  PolicyParseError,
  preparsedCount,
  toCedarContext,
} from '../src/modules/policy/policy-engine';
import { REFUND_POLICY } from './helpers';

const refund = (amountMinor: number, dryRunSupported = false) =>
  evaluatePolicy(parsePolicySet(REFUND_POLICY), {
    agent: 'support-bot',
    tool: 'refund',
    context: { amount_minor: amountMinor },
    dryRunSupported,
  });

describe('policy engine', () => {
  it('allows a small refund and names the policy that allowed it', () => {
    expect(refund(4_000)).toEqual({ outcome: 'allow', reasons: ['refund-small'] });
  });

  it('asks a human for a mid-sized refund', () => {
    expect(refund(48_000)).toEqual({
      outcome: 'ask_human',
      reasons: ['refund-needs-approval'],
    });
  });

  it('blocks a refund over the hard cap, and the forbid is the reason', () => {
    expect(refund(90_000)).toEqual({ outcome: 'block', reasons: ['refund-hard-cap'] });
  });

  it('blocks a tool no policy mentions', () => {
    const result = evaluatePolicy(parsePolicySet(REFUND_POLICY), {
      agent: 'support-bot',
      tool: 'wire_transfer',
      context: { amount_minor: 100 },
      dryRunSupported: false,
    });
    expect(result).toEqual({ outcome: 'block', reasons: ['no_matching_policy'] });
  });

  it('offers a dry run only when the caller can do one', () => {
    const policy = parsePolicySet(`
      @id("bulk-dry-run")
      permit (principal, action == Action::"dry_run", resource == Tool::"bulk_update");
    `);
    const request = { agent: 'a', tool: 'bulk_update', context: {} };
    expect(evaluatePolicy(policy, { ...request, dryRunSupported: true }).outcome).toBe(
      'dry_run',
    );
    expect(evaluatePolicy(policy, { ...request, dryRunSupported: false }).outcome).toBe(
      'block',
    );
  });

  it('blocks when a policy errors during evaluation', () => {
    // amount_minor is missing, so the comparison cannot be evaluated.
    const result = evaluatePolicy(parsePolicySet(REFUND_POLICY), {
      agent: 'support-bot',
      tool: 'refund',
      context: {},
      dryRunSupported: false,
    });
    expect(result).toEqual({ outcome: 'block', reasons: ['policy_error'] });
  });

  it('refuses a policy set that does not parse', () => {
    expect(() => parsePolicySet('permit (principal, action, resource) when { ;')).toThrow(
      PolicyParseError,
    );
  });

  it('says which line a parse error is on', () => {
    const source =
      '@id("a")\npermit (principal, action, resource);\n\nforbid (principal, action, resource)\nwhen { context.x > };';
    expect(() => parsePolicySet(source)).toThrow(/line 5: unexpected token/);
  });

  it('refuses an empty policy set and duplicate ids', () => {
    expect(() => parsePolicySet('   ')).toThrow(PolicyParseError);
    const duplicate = `
      @id("same") permit (principal, action, resource);
      @id("same") forbid (principal, action, resource);
    `;
    expect(() => parsePolicySet(duplicate)).toThrow(/duplicate policy id/);
  });
});

describe('toCedarContext', () => {
  it('keeps strings, whole numbers, booleans, lists and nested records', () => {
    expect(
      toCedarContext({ a: 'x', b: 2, c: true, d: [1, 2], e: { f: 'y' }, g: null }),
    ).toEqual({ a: 'x', b: 2, c: true, d: [1, 2], e: { f: 'y' } });
  });

  it('rejects fractional numbers, with a hint about minor units', () => {
    expect(() => toCedarContext({ amount: 48.5 })).toThrow(/minor units/);
  });
});

// The engine keeps each policy set parsed between calls (docs/benchmark.md).
describe('policy sets kept parsed', () => {
  const capAt = (limit: number) =>
    parsePolicySet(
      `@id("cap-${limit}") permit (principal, action == Action::"act", resource == Tool::"refund") when { context.amount_minor <= ${limit} };`,
    );
  const ask = (parsed: ReturnType<typeof parsePolicySet>, amountMinor: number) =>
    evaluatePolicy(parsed, {
      agent: 'support-bot',
      tool: 'refund',
      context: { amount_minor: amountMinor },
      dryRunSupported: false,
    });

  it('gives the same answer on every call with one policy set', () => {
    const parsed = parsePolicySet(REFUND_POLICY);
    const before = preparsedCount();
    for (let i = 0; i < 5; i++) {
      expect(ask(parsed, 4_000)).toEqual({ outcome: 'allow', reasons: ['refund-small'] });
      expect(ask(parsed, 90_000)).toEqual({
        outcome: 'block',
        reasons: ['refund-hard-cap'],
      });
    }
    // One set, however many calls.
    expect(preparsedCount() - before).toBeLessThanOrEqual(1);
  });

  it('never answers one policy set with another', () => {
    const a = capAt(100);
    const b = capAt(200);
    for (let i = 0; i < 3; i++) {
      expect(ask(a, 150).outcome).toBe('block');
      expect(ask(b, 150)).toEqual({ outcome: 'allow', reasons: ['cap-200'] });
    }
  });

  it('holds a fixed number of sets, and an old one still answers correctly', () => {
    // More sets than there are slots, each with its own limit.
    const sets = Array.from({ length: 300 }, (_, i) => capAt(1_000 + i));
    for (const [i, parsed] of sets.entries()) {
      expect(ask(parsed, 1_000 + i)).toEqual({
        outcome: 'allow',
        reasons: [`cap-${1_000 + i}`],
      });
    }
    expect(preparsedCount()).toBe(256);

    // The first sets lost their slots to later ones. Asked again, each must
    // answer from its own rule and not from the set that took its slot.
    for (const i of [0, 1, 43, 299, 150, 0]) {
      expect(ask(sets[i]!, 1_000 + i)).toEqual({
        outcome: 'allow',
        reasons: [`cap-${1_000 + i}`],
      });
      expect(ask(sets[i]!, 1_001 + i).outcome).toBe('block');
    }
    expect(preparsedCount()).toBe(256);
  });

  it('still blocks on a policy that errors when it is evaluated', () => {
    const parsed = parsePolicySet(
      '@id("needs-amount") forbid (principal, action, resource) when { context.amount_minor > 5 };\n' +
        '@id("open") permit (principal, action, resource);',
    );
    const result = evaluatePolicy(parsed, {
      agent: 'support-bot',
      tool: 'refund',
      context: {},
      dryRunSupported: false,
    });
    expect(result).toEqual({ outcome: 'block', reasons: ['policy_error'] });
  });
});
