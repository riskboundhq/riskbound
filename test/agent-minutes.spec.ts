import { and, eq, gte, sql } from 'drizzle-orm';
import { startOfUtcDay } from '../src/common/clock';
import { agentMinutes, agents, decisions, type DecisionStatus } from '../src/db/schema';
import {
  COUNTED,
  spentTodayFromDecisions,
  spentTodayMinor,
} from '../src/modules/limits/spend';
import { setup, type Setup } from './helpers';

// Running totals for each agent (docs/adr/0032). The database keeps them
// with a trigger; a check reads them in place of adding up every earlier
// decision. Each test holds the totals against the slow sum they replace.

const agentIdOf = async (t: Setup, key = 'support-bot') => {
  const [row] = await t.db
    .select({ id: agents.id })
    .from(agents)
    .where(and(eq(agents.tenantId, t.tenantId), eq(agents.key, key)));
  return row!.id;
};

// Both ways of working out today's spend, which must always agree.
const spend = async (t: Setup, agentId: string) => {
  const fast = await spentTodayMinor(t.appDb, t.tenantId, agentId, t.clock());
  const slow = await spentTodayFromDecisions(t.appDb, t.tenantId, agentId, t.clock());
  expect(fast).toBe(slow);
  return fast;
};

// The count the behaviour model reads, and the same count from the decisions.
const lastHour = async (t: Setup, agentId: string) => {
  const since = new Date(t.clock().getTime() - 3_600_000);
  const fast = await (
    t.behaviour as unknown as {
      countSince(tenant: string, agent: string, since: Date): Promise<number>;
    }
  ).countSince(t.tenantId, agentId, since);
  const [slow] = await t.db
    .select({ n: sql<number>`count(*)::int` })
    .from(decisions)
    .where(
      and(
        eq(decisions.tenantId, t.tenantId),
        eq(decisions.agentId, agentId),
        gte(decisions.createdAt, since),
      ),
    );
  expect(fast).toBe(slow!.n);
  return fast;
};

describe('running totals for an agent', () => {
  it('follows the spend through every way a decision can end', async () => {
    const t = await setup();
    const agentId = await agentIdOf(t);
    expect(await spend(t, agentId)).toBe(0);

    // Allowed: counts.
    const allowed = await t.refund(4_000);
    expect(await spend(t, agentId)).toBe(4_000);

    // Blocked: never counts.
    await t.refund(90_000);
    expect(await spend(t, agentId)).toBe(4_000);

    // Ran: still counts.
    await t.decisions.reportResult(t.tenantId, allowed.id, { status: 'executed' });
    expect(await spend(t, agentId)).toBe(4_000);

    // Failed: stops counting.
    t.advance(70);
    const failed = await t.refund(5_000);
    expect(await spend(t, agentId)).toBe(9_000);
    await t.decisions.reportResult(t.tenantId, failed.id, { status: 'failed' });
    expect(await spend(t, agentId)).toBe(4_000);

    // Waiting for a person: counts while it waits.
    t.advance(70);
    const approved = await t.refund(20_000);
    const rejected = await t.refund(30_000);
    const expired = await t.refund(40_000);
    expect(await spend(t, agentId)).toBe(94_000);

    // Approved: still counts. Then it fails when it runs: stops counting.
    await t.approvals.resolve(t.tenantId, approved.approval!.id, {
      approve: true,
      resolvedBy: 'dana',
    });
    expect(await spend(t, agentId)).toBe(94_000);
    await t.decisions.reportResult(t.tenantId, approved.id, { status: 'failed' });
    expect(await spend(t, agentId)).toBe(74_000);

    // Rejected: stops counting.
    await t.approvals.resolve(t.tenantId, rejected.approval!.id, {
      approve: false,
      resolvedBy: 'dana',
    });
    expect(await spend(t, agentId)).toBe(44_000);

    // Ran out of time: stops counting.
    t.advance(901);
    expect((await t.decisions.get(t.tenantId, expired.id)).status).toBe('expired');
    expect(await spend(t, agentId)).toBe(4_000);
  });

  it('starts again at the start of the UTC day', async () => {
    const t = await setup();
    const agentId = await agentIdOf(t);
    const late = await t.refund(4_000);
    expect(await spend(t, agentId)).toBe(4_000);

    t.advance(14 * 3600 + 60); // 00:01 the next day
    expect(await spend(t, agentId)).toBe(0);
    await t.refund(1_000);
    expect(await spend(t, agentId)).toBe(1_000);

    // Yesterday's action fails today. Today's total does not move.
    await t.decisions.reportResult(t.tenantId, late.id, { status: 'failed' });
    expect(await spend(t, agentId)).toBe(1_000);
  });

  it('enforces the daily cap from the totals', async () => {
    const t = await setup();
    for (let i = 0; i < 20; i++) {
      expect((await t.refund(9_900)).outcome).toBe('allow');
      if (i % 5 === 4) t.advance(61);
    }
    expect((await t.refund(4_000)).reasons).toEqual(['spend_cap']);
    expect((await t.refund(2_000)).outcome).toBe('allow');
    await spend(t, await agentIdOf(t));
  });

  it('counts the last hour exactly, to the second', async () => {
    const t = await setup();
    const agentId = await agentIdOf(t);
    // The clock starts on the hour. Decisions at odd seconds over 80 minutes,
    // some allowed and some blocked: every attempt counts.
    t.advance(17);
    for (let i = 0; i < 40; i++) {
      await t.refund(i % 3 === 0 ? 90_000 : 100);
      t.advance(121);
      await lastHour(t, agentId);
    }
    // Move the start of the window through one minute, a second at a time,
    // so it crosses decisions inside a minute.
    for (let i = 0; i < 130; i++) {
      t.advance(1);
      await lastHour(t, agentId);
    }
    expect(await lastHour(t, agentId)).toBeGreaterThan(0);
  });

  it('keeps one agent apart from another, and counts nothing for an unknown agent', async () => {
    const t = await setup();
    await t.agents.register(t.tenantId, { key: 'other-bot', name: 'Other bot' });
    await t.refund(4_000);
    await t.decisions.decide(t.tenantId, {
      agent: 'other-bot',
      tool: 'refund',
      params: { amount_minor: 700, currency: 'USD' },
    });
    await t.decisions.decide(t.tenantId, {
      agent: 'nobody',
      tool: 'refund',
      params: { amount_minor: 900, currency: 'USD' },
    });
    expect(await spend(t, await agentIdOf(t))).toBe(4_000);
    expect(await spend(t, await agentIdOf(t, 'other-bot'))).toBe(700);
    const rows = await t.db.select().from(agentMinutes);
    expect(rows.reduce((n, r) => n + r.attempts, 0)).toBe(2);
  });

  it('drops rows that no check reads any more', async () => {
    const t = await setup();
    const agentId = await agentIdOf(t);
    await t.refund(100);
    t.advance(3600);
    await t.refund(100);
    t.advance(3 * 86_400);
    await t.refund(100);
    const rows = await t.db
      .select()
      .from(agentMinutes)
      .where(eq(agentMinutes.agentId, agentId));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.minute.getTime()).toBeGreaterThanOrEqual(
      startOfUtcDay(t.clock()).getTime(),
    );
  });

  it('counts the same statuses in the database as in the code', async () => {
    const t = await setup();
    const all: DecisionStatus[] = [
      'allowed',
      'pending_approval',
      'approved',
      'rejected',
      'expired',
      'dry_run',
      'blocked',
      'executed',
      'failed',
    ];
    for (const status of all) {
      const result = (await t.db.execute(
        sql`select riskbound_spend_counts(${status}) as counts`,
      )) as unknown as { rows: { counts: boolean }[] };
      expect(result.rows[0]!.counts, status).toBe(COUNTED.includes(status));
    }
  });
});
