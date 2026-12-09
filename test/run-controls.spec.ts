import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { agents, decisions, events, runTotals, tenants } from '../src/db/schema';
import { runWithTenant } from '../src/db/tenant-scope';
import { RunControlService } from '../src/modules/limits/run';
import { REFUND_POLICY, setup, type Setup } from './helpers';

// Run-level controls (docs/adr/0033): a budget for one run of an agent,
// and a way to stop one run without stopping the agent.

const inRun = (t: Setup, runId: string, amountMinor = 100) =>
  t.decisions.decide(t.tenantId, {
    agent: 'support-bot',
    tool: 'refund',
    params: { amount_minor: amountMinor, currency: 'USD' },
    runId,
  });

const budget = (
  t: Setup,
  b: Partial<{ actions: number; spend: number; minutes: number }>,
) =>
  t.agents.setRunBudget(
    t.tenantId,
    'support-bot',
    {
      runMaxActions: b.actions ?? null,
      runMaxSpendMinor: b.spend ?? null,
      runMaxMinutes: b.minutes ?? null,
    },
    'test',
  );

const control = (t: Setup) => new RunControlService(t.appDb, t.clock, t.eventLog);

// The totals the trigger keeps, and the same numbers from the decisions.
const totals = async (t: Setup, runId: string) => {
  const [fast] = await t.appDb
    .select({ actions: runTotals.actions, spent: runTotals.spentMinor })
    .from(runTotals)
    .where(and(eq(runTotals.tenantId, t.tenantId), eq(runTotals.runId, runId)));
  const [slow] = await t.db
    .select({
      actions: sql<number>`count(*)::int`,
      spent: sql<string>`coalesce(sum(${decisions.amountMinor}) filter (where riskbound_spend_counts(${decisions.status})), 0)`,
    })
    .from(decisions)
    .where(and(eq(decisions.tenantId, t.tenantId), eq(decisions.runId, runId)));
  const got = { actions: fast?.actions ?? 0, spent: Number(fast?.spent ?? 0) };
  expect(got).toEqual({ actions: slow!.actions, spent: Number(slow!.spent) });
  return got;
};

describe('a budget for one run', () => {
  it('lets through as many actions as the budget and blocks the next', async () => {
    const t = await setup();
    await budget(t, { actions: 3 });
    const run = randomUUID();

    for (let i = 0; i < 3; i += 1) expect((await inRun(t, run)).outcome).toBe('allow');
    const fourth = await inRun(t, run);
    expect(fourth).toMatchObject({ outcome: 'block', reasons: ['run_action_cap'] });

    // Another run of the same agent, and an action in no run, go on.
    expect((await inRun(t, randomUUID())).outcome).toBe('allow');
    expect((await t.refund(100)).outcome).toBe('allow');
  });

  it('caps what one run may spend, counting what waits for approval', async () => {
    const t = await setup();
    await budget(t, { spend: 30_000 });
    const run = randomUUID();

    expect((await inRun(t, run, 8_000)).outcome).toBe('allow');
    // Waits for a person, and counts while it waits.
    expect((await inRun(t, run, 20_000)).outcome).toBe('ask_human');
    expect(await inRun(t, run, 5_000)).toMatchObject({
      outcome: 'block',
      reasons: ['run_spend_cap'],
    });
    // Still room for a smaller one.
    expect((await inRun(t, run, 2_000)).outcome).toBe('allow');
    expect(await totals(t, run)).toEqual({ actions: 4, spent: 30_000 });
  });

  it('gives the spend back when an action fails or is refused', async () => {
    const t = await setup();
    const run = randomUUID();
    const done = await inRun(t, run, 4_000);
    expect(await totals(t, run)).toEqual({ actions: 1, spent: 4_000 });
    await t.decisions.reportResult(t.tenantId, done.id, { status: 'failed' });
    expect(await totals(t, run)).toEqual({ actions: 1, spent: 0 });
  });

  it('ends a run that has gone on too long', async () => {
    const t = await setup();
    await budget(t, { minutes: 10 });
    const run = randomUUID();

    expect((await inRun(t, run)).outcome).toBe('allow');
    t.advance(9 * 60);
    expect((await inRun(t, run)).outcome).toBe('allow');
    t.advance(60);
    expect(await inRun(t, run)).toMatchObject({
      outcome: 'block',
      reasons: ['run_time_cap'],
    });
  });

  it('counts each agent in a run on its own', async () => {
    const t = await setup();
    await t.agents.register(t.tenantId, {
      key: 'billing-bot',
      name: 'Billing bot',
      runMaxActions: 1,
    });
    await budget(t, { actions: 2 });
    const run = randomUUID();
    const other = () =>
      t.decisions.decide(t.tenantId, {
        agent: 'billing-bot',
        tool: 'refund',
        params: { amount_minor: 100, currency: 'USD' },
        runId: run,
      });

    expect((await inRun(t, run)).outcome).toBe('allow');
    expect((await other()).outcome).toBe('allow');
    expect((await other()).reasons).toEqual(['run_action_cap']);
    expect((await inRun(t, run)).outcome).toBe('allow');
    expect((await inRun(t, run)).reasons).toEqual(['run_action_cap']);
  });

  it('records the change of a budget, and applies it to a run under way', async () => {
    const t = await setup();
    const run = randomUUID();
    await inRun(t, run);
    await inRun(t, run);
    await budget(t, { actions: 2 });
    expect((await inRun(t, run)).reasons).toEqual(['run_action_cap']);

    const [event] = await t.db
      .select()
      .from(events)
      .where(eq(events.type, 'agent.run_budget_changed'));
    expect(event!.payload).toMatchObject({
      agent: 'support-bot',
      from: { max_actions: null },
      to: { max_actions: 2, max_spend_minor: null, max_minutes: null },
      actor: 'test',
    });
    const [agent] = await t.db.select().from(agents).where(eq(agents.key, 'support-bot'));
    expect(agent!.runMaxActions).toBe(2);
  });
});

describe('what a policy reads about the run', () => {
  const POLICY = `${REFUND_POLICY}
@id("long-run-needs-a-person")
forbid (principal, action == Action::"act", resource)
when { context.run.known && context.run.actions >= 2 };

@id("must-be-in-a-run")
forbid (principal, action, resource == Tool::"payout")
when { !context.run.known };

@id("payout")
permit (principal, action == Action::"act", resource == Tool::"payout");
`;

  it('can ask a person once a run has made a number of actions', async () => {
    const t = await setup({ withPolicy: false });
    const policy = await t.policies.create(t.tenantId, POLICY);
    await t.policies.activate(t.tenantId, policy.version, 'test');
    const run = randomUUID();

    expect((await inRun(t, run)).outcome).toBe('allow');
    expect((await inRun(t, run)).outcome).toBe('allow');
    expect((await inRun(t, run)).outcome).toBe('ask_human');
    // Outside a run the rule does not apply.
    expect((await t.refund(100)).outcome).toBe('allow');
  });

  it('can refuse an action that names no run', async () => {
    const t = await setup({ withPolicy: false });
    const policy = await t.policies.create(t.tenantId, POLICY);
    await t.policies.activate(t.tenantId, policy.version, 'test');
    const payout = (runId?: string) =>
      t.decisions.decide(t.tenantId, {
        agent: 'support-bot',
        tool: 'payout',
        params: {},
        runId,
      });

    expect((await payout()).outcome).toBe('block');
    expect((await payout(randomUUID())).outcome).toBe('allow');
  });

  it('keeps what the policy read, in the decision and in the evidence', async () => {
    const t = await setup();
    const run = randomUUID();
    await inRun(t, run, 700);
    t.advance(125);
    const second = await inRun(t, run, 100);

    const [row] = await t.db.select().from(decisions).where(eq(decisions.id, second.id));
    expect(row!.runSeen).toEqual({ actions: 1, spent_minor: 700, minutes: 2 });
    const [event] = await t.db
      .select()
      .from(events)
      .where(eq(events.decisionId, second.id));
    expect(event!.payload).toMatchObject({
      run_id: run,
      run: { actions: 1, spent_minor: 700, minutes: 2 },
    });

    // Outside a run nothing is kept.
    const plain = await t.refund(100);
    const [none] = await t.db.select().from(decisions).where(eq(decisions.id, plain.id));
    expect(none!.runSeen).toBeNull();
  });

  it('gives a simulation and a replay the same numbers', async () => {
    const t = await setup({ withPolicy: false });
    const base = await t.policies.create(t.tenantId, REFUND_POLICY);
    await t.policies.activate(t.tenantId, base.version, 'test');
    const run = randomUUID();
    for (let i = 0; i < 4; i += 1) await inRun(t, run);

    const simulate = (actions?: number) =>
      t.policies.simulate(t.tenantId, {
        source: POLICY,
        agent: 'support-bot',
        tool: 'refund',
        params: { amount_minor: 100 },
        dryRunSupported: false,
        spentTodayMinor: 0,
        run: actions === undefined ? undefined : { actions, spent_minor: 0, minutes: 0 },
      });
    expect((await simulate())?.draft?.outcome).toBe('allow');
    expect((await simulate(1))?.draft?.outcome).toBe('allow');
    expect((await simulate(2))?.draft?.outcome).toBe('ask_human');

    // The third and fourth actions of the run would have gone to a person.
    const replayed = await t.replay.replay(t.tenantId, { source: POLICY, days: 1 });
    expect(replayed.changed).toBe(2);
  });
});

describe('stopping one run', () => {
  it('blocks the rest of that run and nothing else', async () => {
    const t = await setup();
    const run = randomUUID();
    expect((await inRun(t, run)).outcome).toBe('allow');

    const view = await control(t).stop(t.tenantId, run, 'dana', 'looping');
    expect(view.stopped).toMatchObject({ by: 'dana', reason: 'looping' });
    expect(view.agents).toMatchObject([{ agent: 'support-bot', actions: 1 }]);

    expect(await inRun(t, run)).toMatchObject({
      outcome: 'block',
      reasons: ['run_stopped'],
    });
    expect((await inRun(t, randomUUID())).outcome).toBe('allow');
    expect((await t.refund(100)).outcome).toBe('allow');
  });

  it('can stop a run before its first action, and records the stop once', async () => {
    const t = await setup();
    const run = randomUUID();
    await control(t).stop(t.tenantId, run, 'dana');
    const again = await control(t).stop(t.tenantId, run, 'someone else', 'again');
    // The first stop stands.
    expect(again.stopped).toMatchObject({ by: 'dana', reason: null });
    expect((await inRun(t, run)).reasons).toEqual(['run_stopped']);

    const stops = await t.db.select().from(events).where(eq(events.type, 'run.stopped'));
    expect(stops).toHaveLength(1);
    expect(stops[0]!.payload).toEqual({ run_id: run, actor: 'dana', reason: null });
  });

  it("does not spend the agent's rate on a stopped run", async () => {
    const t = await setup();
    const run = randomUUID();
    await control(t).stop(t.tenantId, run, 'dana');
    // More than the agent's 30 a minute.
    for (let i = 0; i < 40; i += 1) {
      expect((await inRun(t, run)).reasons).toEqual(['run_stopped']);
    }
    expect((await t.refund(100)).outcome).toBe('allow');
  });

  it("is one organisation's own: another cannot stop or see the run", async () => {
    const t = await setup();
    const run = randomUUID();
    await inRun(t, run);
    const [other] = await t.db.insert(tenants).values({ name: 'Other' }).returning();
    const theirs = await runWithTenant(other!.id, () =>
      control(t).stop(other!.id, run, 'mallory'),
    );
    expect(theirs.agents).toEqual([]);
    expect((await inRun(t, run)).outcome).toBe('allow');
  });
});

describe('the alert for a run that reached its budget', () => {
  it('is raised once for the agent, with the run and the limit', async () => {
    const t = await setup();
    await budget(t, { actions: 1 });
    const run = randomUUID();
    await inRun(t, run);
    await inRun(t, run);
    await inRun(t, run);
    await t.alerts.settled();

    const open = (
      await t.alerts.list(t.tenantId, { status: 'open', limit: 50 })
    ).alerts.filter((a) => a.kind === 'run_limit_reached');
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({
      agent: 'support-bot',
      occurrences: 2,
      detail: { run_id: run, limit: 'run_action_cap', tool: 'refund' },
    });
  });
});
