import { and, eq } from 'drizzle-orm';
import { decisions, events } from '../src/db/schema';
import { REFUND_POLICY, setup, type Setup } from './helpers';

// The behaviour model in the decision pipeline (docs/adr/0021): it learns
// the agent's normal, the policy reads what it says, and what it said is
// recorded on the decision and signed into its event.

// The test policy, plus one rule that reads the model.
const POLICY_WITH_BEHAVIOUR = `${REFUND_POLICY}
@id("unusual-needs-a-person")
forbid (principal, action == Action::"act", resource)
when { context.behaviour.score >= 60 };
`;

async function withBehaviourPolicy(): Promise<Setup> {
  const t = await setup({ withPolicy: false });
  const policy = await t.policies.create(t.tenantId, POLICY_WITH_BEHAVIOUR);
  await t.policies.activate(t.tenantId, policy.version, 'test');
  return t;
}

// 25 ordinary refunds: USD, 1,000 to 3,000 cents, `gap` seconds apart.
async function teach(t: Setup, gap = 30 * 60) {
  for (let i = 0; i < 25; i++) {
    t.advance(gap);
    const d = await t.refund(1_000 + (i % 5) * 500, { order_id: `ord_${i}` });
    expect(d.outcome).toBe('allow');
  }
  // Past the profile cache, so the next decision sees all 25.
  t.advance(10 * 60);
}

const stored = async (t: Setup, id: string) => {
  const [row] = await t.db.select().from(decisions).where(eq(decisions.id, id));
  return row!;
};

describe('behaviour model in the pipeline', () => {
  it('adds nothing before it has learned the agent', async () => {
    const t = await withBehaviourPolicy();
    const d = await t.refund(9_500, { order_id: 'ord_new', iban: 'GB00' });
    expect(d.outcome).toBe('allow');
    expect((await stored(t, d.id)).behaviour).toMatchObject({ learned: false, score: 0 });
  });

  it('lets an ordinary action through once it has learned', async () => {
    const t = await withBehaviourPolicy();
    await teach(t);
    const d = await t.refund(2_000, { order_id: 'ord_ok' });
    expect(d.outcome).toBe('allow');
    expect((await stored(t, d.id)).behaviour).toMatchObject({
      learned: true,
      learned_from: 25,
      score: 0,
      band: 'low',
    });
  });

  it('sends an action far from the normal to a person, through the policy', async () => {
    const t = await withBehaviourPolicy();
    await teach(t);
    // Within the refund rules (under 10,000 is normally allowed), but over
    // three times the usual high, with a field this agent never sends.
    const d = await t.refund(9_500, { order_id: 'ord_odd', iban: 'GB00' });
    expect(d.outcome).toBe('ask_human');

    const row = await stored(t, d.id);
    expect(row.behaviour).toMatchObject({ learned: true, band: 'high' });
    const codes = (row.behaviour!.signals as { code: string }[])
      .map((s) => s.code)
      .sort();
    expect(codes).toEqual(['amount_far_above_usual', 'new_field']);

    // What the model said is part of the signed record.
    const [event] = await t.db
      .select()
      .from(events)
      .where(and(eq(events.decisionId, d.id), eq(events.type, 'decision.made')));
    expect(event!.payload.behaviour).toEqual(row.behaviour);
  });

  it('learns a new agent at once, not after the profile cache expires', async () => {
    const t = await withBehaviourPolicy();
    // All within a few minutes: a cached empty profile would see none of it.
    await teach(t, 5);
    const d = await t.refund(9_500, { order_id: 'ord_odd', iban: 'GB00' });
    expect(d.outcome).toBe('ask_human');
    const o = await t.behaviour.overview(t.tenantId, 'support-bot', t.clock());
    expect(o.profile.learnedFrom).toBe(25);
  });

  it('never blocks on its own: a policy that ignores it decides as before', async () => {
    const t = await setup();
    await teach(t);
    const d = await t.refund(9_500, { order_id: 'ord_odd', iban: 'GB00' });
    expect(d.outcome).toBe('allow');
    expect((await stored(t, d.id)).behaviour).toMatchObject({ band: 'high' });
  });

  it('never learns from blocked attempts', async () => {
    const t = await withBehaviourPolicy();
    await teach(t);
    // Blocked by the hard cap, again and again.
    for (let i = 0; i < 30; i++) {
      t.advance(60);
      expect((await t.refund(60_000)).outcome).toBe('block');
    }
    t.advance(10 * 60);
    const profile = await t.behaviour.profile(t.tenantId, (await agentId(t))!, t.clock());
    expect(profile.learnedFrom).toBe(25);
    expect(profile.tools.refund!.amount!.max).toBe(3_000);
  });
});

async function agentId(t: Setup) {
  const [row] = await t.db.select({ id: decisions.agentId }).from(decisions).limit(1);
  return row?.id ?? null;
}

describe('behaviour overview', () => {
  it('shows what it learned, what was unusual and what people suggest', async () => {
    const t = await withBehaviourPolicy();
    await teach(t);
    await t.refund(9_500, { order_id: 'ord_odd', iban: 'GB00' });
    // A person approves 20 mid-sized refunds in a row, a few hours apart so
    // the agent's daily spend cap is never reached.
    for (let i = 0; i < 20; i++) {
      t.advance(3 * 60 * 60);
      const d = await t.refund(11_000 + i * 50);
      expect(d.outcome).toBe('ask_human');
      await t.approvals.resolve(t.tenantId, d.approval!.id, {
        approve: true,
        resolvedBy: 'dana@finance',
      });
    }

    const o = await t.behaviour.overview(t.tenantId, 'support-bot', t.clock());
    expect(o.profile.tools.refund!.count).toBeGreaterThanOrEqual(25);
    // Unusual, newest first: the first two large refunds were 3.7x the
    // usual high when they came, one run of two. Once a person approved them
    // they became normal, so the eighteen after them were not unusual. Then
    // the odd one.
    expect(o.unusual.map((u) => [u.count, u.signals.map((x) => x.code).sort()])).toEqual([
      [2, ['amount_far_above_usual']],
      [1, ['amount_far_above_usual', 'new_field']],
    ]);
    expect(o.suggestions).toEqual([
      expect.objectContaining({
        kind: 'allow_without_asking',
        tool: 'refund',
        amountMinor: 11_950,
      }),
    ]);
  });

  it('keeps a loop to one entry, so it cannot hide another incident', async () => {
    const t = await withBehaviourPolicy();
    await teach(t, 5);
    await t.refund(9_500, { order_id: 'ord_odd', iban: 'GB00' });
    // 40 refunds in a minute: a burst, recorded on every one past the line.
    for (let i = 0; i < 40; i++) await t.refund(2_000, { order_id: `loop_${i}` });
    const o = await t.behaviour.overview(t.tenantId, 'support-bot', t.clock());
    expect(o.unusual[0]).toMatchObject({
      signals: [expect.objectContaining({ code: 'burst' })],
    });
    expect(o.unusual[0]!.count).toBeGreaterThan(1);
    expect(o.unusual.some((u) => u.signals.some((x) => x.code === 'new_field'))).toBe(
      true,
    );
  });

  it('says so for an agent it does not know', async () => {
    const t = await withBehaviourPolicy();
    await expect(t.behaviour.overview(t.tenantId, 'nobody', t.clock())).rejects.toThrow(
      /not found/,
    );
  });
});
