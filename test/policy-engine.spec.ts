import {
  evaluatePolicy,
  parsePolicySet,
  PolicyParseError,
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
