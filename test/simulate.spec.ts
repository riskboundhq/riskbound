import { count, eq } from 'drizzle-orm';
import { decisions, events } from '../src/db/schema';
import { PolicyParseError } from '../src/modules/policy/policy-engine';
import { REFUND_POLICY, setup } from './helpers';

// A stricter draft: refunds over $50 need a person, nothing over $200 runs.
const STRICTER = REFUND_POLICY.replace('<= 10000', '<= 5000').replace(/50000/g, '20000');

const refund = (amountMinor: number, extra: Record<string, unknown> = {}) => ({
  agent: 'support-bot',
  tool: 'refund',
  params: { amount_minor: amountMinor, currency: 'USD' },
  dryRunSupported: false,
  spentTodayMinor: 0,
  ...extra,
});

describe('policy simulator', () => {
  it('answers for the live policy the same way a real decision would', async () => {
    const t = await setup();
    for (const amount of [4_000, 48_000, 90_000]) {
      const sim = await t.policies.simulate(t.tenantId, refund(amount));
      const real = await t.refund(amount);
      expect(sim.live).toEqual({
        outcome: real.outcome,
        reasons: real.reasons,
        version: real.policyVersion,
      });
    }
  });

  it('compares a draft with the live policy', async () => {
    const t = await setup();
    const sim = await t.policies.simulate(
      t.tenantId,
      refund(8_000, { source: STRICTER }),
    );
    expect(sim.live).toMatchObject({ outcome: 'allow', reasons: ['refund-small'] });
    expect(sim.draft).toEqual({
      outcome: 'ask_human',
      reasons: ['refund-needs-approval'],
    });
  });

  it('records nothing and does not count against limits', async () => {
    const t = await setup();
    const [before] = await t.db.select({ n: count() }).from(events);
    for (let i = 0; i < 40; i++) await t.policies.simulate(t.tenantId, refund(9_900));

    expect(await t.db.select({ n: count() }).from(decisions)).toEqual([{ n: 0 }]);
    expect(await t.db.select({ n: count() }).from(events)).toEqual([before]);
    // 40 simulations did not use up the 30-a-minute rate limit.
    expect((await t.refund(100)).outcome).toBe('allow');
  });

  it('lets a policy see what was spent today', async () => {
    const t = await setup();
    const budget = `
      @id("daily-budget")
      permit (principal, action == Action::"act", resource == Tool::"refund")
      when { context.spent_today_minor + context.amount_minor <= 20000 };
    `;
    const within = await t.policies.simulate(
      t.tenantId,
      refund(5_000, { source: budget, spentTodayMinor: 10_000 }),
    );
    const over = await t.policies.simulate(
      t.tenantId,
      refund(5_000, { source: budget, spentTodayMinor: 18_000 }),
    );
    expect(within.draft?.outcome).toBe('allow');
    expect(over.draft).toEqual({ outcome: 'block', reasons: ['no_matching_policy'] });
  });

  it('does not let request params overwrite the reserved keys', async () => {
    const t = await setup();
    const sim = await t.policies.simulate(
      t.tenantId,
      refund(4_000, {
        params: { amount_minor: 4_000, tool: 'something_else', spent_today_minor: -1 },
      }),
    );
    expect(sim.live?.outcome).toBe('allow');
  });

  it('refuses a draft that does not parse', async () => {
    const t = await setup();
    await expect(
      t.policies.simulate(
        t.tenantId,
        refund(100, { source: 'permit (principal, action' }),
      ),
    ).rejects.toBeInstanceOf(PolicyParseError);
  });

  it('reports no live result when nothing is live yet', async () => {
    const t = await setup({ withPolicy: false });
    const sim = await t.policies.simulate(
      t.tenantId,
      refund(100, { source: REFUND_POLICY }),
    );
    expect(sim.live).toBeNull();
    expect(sim.draft?.outcome).toBe('allow');
  });

  it('reads one version in full', async () => {
    const t = await setup();
    const v = await t.policies.getVersion(t.tenantId, 1);
    expect(v).toMatchObject({ version: 1, active: true, source: REFUND_POLICY });
    await expect(t.policies.getVersion(t.tenantId, 9)).rejects.toThrow(/not found/);
  });
});

describe('decisions after the shared context change', () => {
  it('still applies the policy to the real amount', async () => {
    const t = await setup();
    const rows = await t.db
      .select()
      .from(decisions)
      .where(eq(decisions.tenantId, t.tenantId));
    expect(rows).toHaveLength(0);
    expect((await t.refund(90_000)).reasons).toEqual(['refund-hard-cap']);
  });
});
