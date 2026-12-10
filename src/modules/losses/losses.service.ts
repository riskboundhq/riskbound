import { and, desc, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Clock } from '../../common/clock';
import {
  ConflictError,
  ForbiddenError,
  InvalidInputError,
  NotFoundError,
} from '../../common/errors';
import {
  agents,
  decisions,
  LOSS_KINDS,
  losses,
  tenants,
  type LossKind,
  type Outcome,
} from '../../db/schema';
import { rowsOf } from '../../db/rows';
import type { Db } from '../../db/types';
import type { EventLog } from '../decisions/event-log';

export const LOSSES = Symbol('LOSSES');

// The fewest organisations a pooled figure is made from. The database
// function holds the same number and is what enforces it.
export const BENCHMARK_MIN_ORGS = 5;
// The fewest decisions an organisation needs in the period to be counted.
export const BENCHMARK_MIN_DECISIONS = 100;

const RAN = ['allowed', 'approved', 'executed', 'failed'] as const;

const minor = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const actor = z.string().trim().min(1).max(120).optional();
const note = z.string().trim().max(2000).optional();

export const recordLossSchema = z
  .object({
    // The decision the loss came from. Leave out for an action that never
    // went through Riskbound, and name the agent.
    decision_id: z.string().uuid().optional(),
    agent: z.string().min(1).max(120).optional(),
    tool: z.string().min(1).max(120).optional(),
    kind: z.enum(LOSS_KINDS),
    amount_minor: minor,
    recovered_minor: minor.default(0),
    currency: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{3,8}$/)
      .optional(),
    occurred_at: z.string().datetime().optional(),
    note,
    actor,
  })
  .refine((v) => v.decision_id || v.agent, {
    message: 'give the decision_id, or the agent when there was no decision',
  })
  .refine((v) => v.recovered_minor <= v.amount_minor, {
    message: 'recovered_minor cannot be more than amount_minor',
  });
export type RecordLoss = z.infer<typeof recordLossSchema>;

export const updateLossSchema = z
  .object({
    amount_minor: minor.optional(),
    recovered_minor: minor.optional(),
    status: z.enum(['open', 'closed']).optional(),
    note,
    actor,
  })
  .refine(
    (v) =>
      v.amount_minor !== undefined ||
      v.recovered_minor !== undefined ||
      v.status !== undefined ||
      v.note !== undefined,
    { message: 'nothing to change' },
  );
export type UpdateLoss = z.infer<typeof updateLossSchema>;

export const listLossesSchema = z.object({
  agent: z.string().min(1).max(120).optional(),
  status: z.enum(['open', 'closed']).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});
export type ListLosses = z.infer<typeof listLossesSchema>;

export const windowSchema = z.object({
  window_days: z.coerce.number().int().min(1).max(365).default(90),
});

export const optInSchema = z.object({ on: z.boolean(), actor });
export type OptIn = z.infer<typeof optInSchema>;

export interface LossView {
  id: string;
  decisionId: string | null;
  // What Riskbound had answered, or null when the action was never checked.
  decisionOutcome: Outcome | null;
  agent: string;
  tool: string | null;
  kind: LossKind;
  amountMinor: number;
  recoveredMinor: number;
  netMinor: number;
  currency: string;
  occurredAt: string;
  status: 'open' | 'closed';
  note: string | null;
  recordedAt: string;
  recordedBy: string;
}

// The losses of one agent in one currency over a window, beside the money
// its actions moved in that currency. For the Losses page and for the price.
export interface LossFigures {
  agent: string;
  currency: string;
  losses: number;
  // Losses from actions that never went through Riskbound.
  notChecked: number;
  grossMinor: number;
  recoveredMinor: number;
  netMinor: number;
  // Money moved by actions that ran, in the same currency and window.
  movedMinor: number;
  ranActions: number;
  // Net loss as a share of the money moved, in basis points. Null when
  // nothing moved.
  lossRateBps: number | null;
  byKind: { kind: LossKind; losses: number; netMinor: number }[];
}

function view(row: typeof losses.$inferSelect): LossView {
  return {
    id: row.id,
    decisionId: row.decisionId,
    decisionOutcome: row.decisionOutcome,
    agent: row.agentKey,
    tool: row.tool,
    kind: row.kind,
    amountMinor: row.amountMinor,
    recoveredMinor: row.recoveredMinor,
    netMinor: row.amountMinor - row.recoveredMinor,
    currency: row.currency,
    occurredAt: row.occurredAt.toISOString(),
    status: row.status,
    note: row.note,
    recordedAt: row.recordedAt.toISOString(),
    recordedBy: row.recordedBy,
  };
}

// What a failure cost, and how an organisation compares (docs/adr/0043).
//
// A person records a loss an agent's action caused. Riskbound does not find
// losses and does not judge them: it keeps what it is told, ties it to the
// decision when there was one, and adds it up. Every record and change is
// an event. The note is a person's own words and stays out of the events.
export class LossesService {
  constructor(private readonly deps: { db: Db; clock: Clock; eventLog: EventLog }) {}

  async record(tenantId: string, input: RecordLoss, by: string): Promise<LossView> {
    const { db, clock, eventLog } = this.deps;
    const now = clock();
    let agent = input.agent ?? null;
    let tool = input.tool ?? null;
    let currency = input.currency ?? null;
    let occurredAt = input.occurred_at ? new Date(input.occurred_at) : null;
    let outcome: Outcome | null = null;

    if (input.decision_id) {
      const [decision] = await db
        .select()
        .from(decisions)
        .where(
          and(eq(decisions.tenantId, tenantId), eq(decisions.id, input.decision_id)),
        );
      if (!decision) throw new NotFoundError('decision');
      if (agent && agent !== decision.agentKey) {
        throw new InvalidInputError(
          `That decision was for agent "${decision.agentKey}", not "${agent}"`,
        );
      }
      if (currency && decision.currency && currency !== decision.currency) {
        throw new InvalidInputError(
          `That decision was in ${decision.currency}. Record the loss in the same currency`,
        );
      }
      agent = decision.agentKey;
      tool = tool ?? decision.tool;
      currency = currency ?? decision.currency;
      occurredAt = occurredAt ?? decision.createdAt;
      outcome = decision.outcome;
    } else {
      const [known] = await db
        .select({ id: agents.id })
        .from(agents)
        .where(and(eq(agents.tenantId, tenantId), eq(agents.key, agent!)));
      if (!known) throw new NotFoundError('agent');
    }
    if (!currency) {
      throw new InvalidInputError('Give the currency of the loss, such as USD');
    }
    occurredAt = occurredAt ?? now;
    if (occurredAt.getTime() > now.getTime() + 5 * 60 * 1000) {
      throw new InvalidInputError('occurred_at is in the future');
    }

    return db.transaction(async (tx) => {
      const [row] = await tx
        .insert(losses)
        .values({
          tenantId,
          decisionId: input.decision_id ?? null,
          decisionOutcome: outcome,
          agentKey: agent!,
          tool,
          kind: input.kind,
          amountMinor: input.amount_minor,
          recoveredMinor: input.recovered_minor,
          currency: currency!,
          occurredAt: occurredAt!,
          note: input.note || null,
          recordedAt: now,
          recordedBy: by,
          updatedAt: now,
        })
        .returning();
      await eventLog.append(tx, now, {
        tenantId,
        type: 'loss.recorded',
        decisionId: input.decision_id ?? null,
        payload: {
          loss_id: row!.id,
          agent: row!.agentKey,
          tool: row!.tool,
          kind: row!.kind,
          amount_minor: row!.amountMinor,
          recovered_minor: row!.recoveredMinor,
          currency: row!.currency,
          occurred_at: row!.occurredAt.toISOString(),
          // Whether Riskbound had been asked, and what it answered.
          decision_outcome: outcome,
          actor: by,
        },
      });
      return view(row!);
    });
  }

  // Changes the figures or closes a loss. A closed loss is final: it is
  // opened again before anything else about it changes.
  async update(
    tenantId: string,
    id: string,
    input: UpdateLoss,
    by: string,
  ): Promise<LossView> {
    const { db, clock, eventLog } = this.deps;
    const now = clock();
    return db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(losses)
        .where(and(eq(losses.tenantId, tenantId), eq(losses.id, id)))
        .for('update');
      if (!row) throw new NotFoundError('loss');
      const figures =
        input.amount_minor !== undefined || input.recovered_minor !== undefined;
      if (row.status === 'closed' && figures && input.status !== 'open') {
        throw new ConflictError(
          'This loss is closed. Open it again before changing its figures',
        );
      }
      const amountMinor = input.amount_minor ?? row.amountMinor;
      const recoveredMinor = input.recovered_minor ?? row.recoveredMinor;
      if (recoveredMinor > amountMinor) {
        throw new InvalidInputError('recovered_minor cannot be more than amount_minor');
      }
      const status = input.status ?? row.status;
      const [next] = await tx
        .update(losses)
        .set({
          amountMinor,
          recoveredMinor,
          status,
          note: input.note === undefined ? row.note : input.note || null,
          updatedAt: now,
        })
        .where(and(eq(losses.tenantId, tenantId), eq(losses.id, id)))
        .returning();
      // A change to the note alone is not an event: the note is not on the
      // record in the first place.
      if (
        amountMinor !== row.amountMinor ||
        recoveredMinor !== row.recoveredMinor ||
        status !== row.status
      ) {
        await eventLog.append(tx, now, {
          tenantId,
          type: 'loss.updated',
          decisionId: row.decisionId,
          payload: {
            loss_id: id,
            agent: row.agentKey,
            amount_minor: amountMinor,
            recovered_minor: recoveredMinor,
            status,
            was: {
              amount_minor: row.amountMinor,
              recovered_minor: row.recoveredMinor,
              status: row.status,
            },
            actor: by,
          },
        });
      }
      return view(next!);
    });
  }

  async list(tenantId: string, query: ListLosses): Promise<{ losses: LossView[] }> {
    const rows = await this.deps.db
      .select()
      .from(losses)
      .where(
        and(
          eq(losses.tenantId, tenantId),
          query.agent ? eq(losses.agentKey, query.agent) : undefined,
          query.status ? eq(losses.status, query.status) : undefined,
        ),
      )
      .orderBy(desc(losses.occurredAt), desc(losses.recordedAt))
      .limit(query.limit);
    return { losses: rows.map(view) };
  }

  // Losses beside the money moved, for each agent and currency, over the
  // last `windowDays` days.
  async figures(tenantId: string, windowDays: number): Promise<LossFigures[]> {
    const { db, clock } = this.deps;
    const now = clock();
    const since = new Date(now.getTime() - windowDays * 86_400_000);
    const lost = await db
      .select()
      .from(losses)
      .where(
        and(
          eq(losses.tenantId, tenantId),
          gte(losses.occurredAt, since),
          lt(losses.occurredAt, new Date(now.getTime() + 1)),
        ),
      );
    if (lost.length === 0) return [];
    const moved = await db
      .select({
        agent: decisions.agentKey,
        currency: decisions.currency,
        moved: sql<string>`coalesce(sum(${decisions.amountMinor}), 0)`,
        ran: sql<number>`count(*)::int`,
      })
      .from(decisions)
      .where(
        and(
          eq(decisions.tenantId, tenantId),
          gte(decisions.createdAt, since),
          inArray(decisions.status, [...RAN]),
        ),
      )
      .groupBy(decisions.agentKey, decisions.currency);

    const out = new Map<string, LossFigures>();
    for (const l of lost) {
      const key = `${l.agentKey}\u0000${l.currency}`;
      let f = out.get(key);
      if (!f) {
        const m = moved.find((x) => x.agent === l.agentKey && x.currency === l.currency);
        f = {
          agent: l.agentKey,
          currency: l.currency,
          losses: 0,
          notChecked: 0,
          grossMinor: 0,
          recoveredMinor: 0,
          netMinor: 0,
          movedMinor: Number(m?.moved ?? 0),
          ranActions: m?.ran ?? 0,
          lossRateBps: null,
          byKind: [],
        };
        out.set(key, f);
      }
      const net = l.amountMinor - l.recoveredMinor;
      f.losses += 1;
      if (!l.decisionId) f.notChecked += 1;
      f.grossMinor += l.amountMinor;
      f.recoveredMinor += l.recoveredMinor;
      f.netMinor += net;
      const kind = f.byKind.find((k) => k.kind === l.kind);
      if (kind) {
        kind.losses += 1;
        kind.netMinor += net;
      } else {
        f.byKind.push({ kind: l.kind, losses: 1, netMinor: net });
      }
    }
    for (const f of out.values()) {
      f.lossRateBps =
        f.movedMinor > 0
          ? Math.round((f.netMinor * 10_000 * 10) / f.movedMinor) / 10
          : null;
      f.byKind.sort((a, b) => b.netMinor - a.netMinor);
    }
    return [...out.values()].sort((a, b) => b.netMinor - a.netMinor);
  }

  // ---- The pooled benchmark.

  async optIn(tenantId: string): Promise<{ on: boolean }> {
    const [row] = await this.deps.db
      .select({ on: tenants.benchmarkOptIn })
      .from(tenants)
      .where(eq(tenants.id, tenantId));
    if (!row) throw new NotFoundError('tenant');
    return { on: row.on };
  }

  async setOptIn(tenantId: string, on: boolean, by: string): Promise<{ on: boolean }> {
    const now = this.deps.clock();
    await this.deps.db.transaction(async (tx) => {
      const [row] = await tx
        .select({ on: tenants.benchmarkOptIn })
        .from(tenants)
        .where(eq(tenants.id, tenantId))
        // The same lock the evidence log takes (see EventLog.append).
        .for('no key update');
      if (!row) throw new NotFoundError('tenant');
      if (row.on === on) return;
      await tx
        .update(tenants)
        .set({ benchmarkOptIn: on })
        .where(eq(tenants.id, tenantId));
      await this.deps.eventLog.append(tx, now, {
        tenantId,
        type: 'tenant.benchmark_opt_in_changed',
        decisionId: null,
        payload: { on, actor: by },
      });
    });
    return { on };
  }

  // The pooled figures over the last `windowDays` days. Each is the middle
  // and the quartiles across organisations that opted in, and is left out
  // when fewer than five have it.
  async pooled(windowDays: number) {
    const now = this.deps.clock();
    const from = new Date(now.getTime() - windowDays * 86_400_000);
    const rows = rowsOf<{
      metric: string;
      organisations: number;
      p25: number;
      median: number;
      p75: number;
    }>(
      await this.deps.db.execute(
        sql`select * from riskbound_benchmark(${from.toISOString()}::timestamptz, ${now.toISOString()}::timestamptz)`,
      ),
    );
    return rows.map((r) => ({
      metric: r.metric,
      organisations: Number(r.organisations),
      p25: Number(r.p25),
      median: Number(r.median),
      p75: Number(r.p75),
    }));
  }

  // An organisation's own ratios, worked out the same way as the pooled
  // ones, to set beside them.
  private async own(tenantId: string, windowDays: number) {
    const { db, clock } = this.deps;
    const now = clock();
    const since = new Date(now.getTime() - windowDays * 86_400_000);
    const [d] = await db
      .select({
        decisions: sql<number>`count(*)::int`,
        blocked: sql<number>`count(*) filter (where ${decisions.outcome} = 'block')::int`,
        held: sql<number>`count(*) filter (where ${decisions.outcome} = 'ask_human')::int`,
        ran: sql<number>`count(*) filter (where ${decisions.status} in ('allowed', 'approved', 'executed', 'failed'))::int`,
        failed: sql<number>`count(*) filter (where ${decisions.status} = 'failed')::int`,
      })
      .from(decisions)
      .where(and(eq(decisions.tenantId, tenantId), gte(decisions.createdAt, since)));
    const figures = await this.figures(tenantId, windowDays);
    const total = d?.decisions ?? 0;
    const ran = d?.ran ?? 0;
    // The currency most money moved in, as the pooled figures use.
    const main = [...figures].sort((a, b) => b.movedMinor - a.movedMinor)[0];
    return {
      decisions: total,
      enough: total >= BENCHMARK_MIN_DECISIONS,
      blocked_share: total > 0 ? (d!.blocked ?? 0) / total : null,
      held_share: total > 0 ? (d!.held ?? 0) / total : null,
      failed_share: ran > 0 ? (d!.failed ?? 0) / ran : null,
      losses_per_10k_actions:
        ran > 0 ? (figures.reduce((n, f) => n + f.losses, 0) * 10_000) / ran : null,
      loss_rate_bps: main?.lossRateBps ?? (ran > 0 ? 0 : null),
    };
  }

  // The benchmark for an organisation that opted in: the pooled figures,
  // and its own beside them.
  async benchmark(tenantId: string, windowDays: number) {
    const { on } = await this.optIn(tenantId);
    if (!on) {
      throw new ForbiddenError(
        'not_opted_in',
        'The benchmark is for organisations that are counted in it. Turn it on first',
      );
    }
    const [pooled, own] = await Promise.all([
      this.pooled(windowDays),
      this.own(tenantId, windowDays),
    ]);
    return {
      windowDays,
      minOrganisations: BENCHMARK_MIN_ORGS,
      minDecisions: BENCHMARK_MIN_DECISIONS,
      own,
      pooled,
    };
  }
}
