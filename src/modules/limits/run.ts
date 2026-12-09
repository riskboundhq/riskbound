import { and, asc, eq } from 'drizzle-orm';
import type { Clock } from '../../common/clock';
import { agents, runStops, runTotals, type RunSeen } from '../../db/schema';
import type { Db } from '../../db/types';
import type { EventLog } from '../decisions/event-log';

// Run-level controls: a budget for one run of an agent, and a way to stop
// one run without stopping the agent. See docs/adr/0033.
//
// A run is counted from the decisions made in it, which Riskbound saw
// itself. The trace steps an agent reports are never read here.
//
// The run id comes from the caller. An honest agent that loops is held by
// its run budget; an agent that makes up a new run id for every action is
// not, and the per-agent limits and the kill switch are what hold that one.

export const RUN_CONTROL = Symbol('RUN_CONTROL');

export type RunLimitReason = 'run_action_cap' | 'run_spend_cap' | 'run_time_cap';
export const RUN_LIMIT_REASONS: readonly string[] = [
  'run_action_cap',
  'run_spend_cap',
  'run_time_cap',
] satisfies RunLimitReason[];

export interface RunBudget {
  runMaxActions: number | null;
  runMaxSpendMinor: number | null;
  runMaxMinutes: number | null;
}

export interface RunState {
  stopped: boolean;
  // What this agent had used in the run before the action being checked.
  seen: RunSeen;
}

const NOTHING: RunSeen = { actions: 0, spent_minor: 0, minutes: 0 };
const MINUTE_MS = 60_000;

// What the policy reads as context.run. Outside a run, `known` is false and
// the numbers are zero, so a rule can refuse an action that names no run.
export function toRunContext(seen: RunSeen | null | undefined) {
  return { known: !!seen, ...(seen ?? NOTHING) };
}

// Two small reads by primary key. The cost does not grow with the length
// of the run (docs/adr/0032).
export async function runState(
  db: Db,
  tenantId: string,
  runId: string,
  agentId: string,
  now: Date,
): Promise<RunState> {
  const [[stop], [totals]] = await Promise.all([
    db
      .select({ at: runStops.stoppedAt })
      .from(runStops)
      .where(and(eq(runStops.tenantId, tenantId), eq(runStops.runId, runId))),
    db
      .select({
        firstAt: runTotals.firstAt,
        actions: runTotals.actions,
        spentMinor: runTotals.spentMinor,
      })
      .from(runTotals)
      .where(
        and(
          eq(runTotals.tenantId, tenantId),
          eq(runTotals.runId, runId),
          eq(runTotals.agentId, agentId),
        ),
      ),
  ]);
  return {
    stopped: !!stop,
    seen: totals
      ? {
          actions: totals.actions,
          spent_minor: Number(totals.spentMinor),
          minutes: Math.max(
            0,
            Math.floor((now.getTime() - totals.firstAt.getTime()) / MINUTE_MS),
          ),
        }
      : { ...NOTHING },
  };
}

// Which limit this action would pass, if any. The action itself counts: a
// budget of 10 actions lets ten through and blocks the eleventh.
export function overBudget(
  budget: RunBudget,
  seen: RunSeen,
  amountMinor: number | null,
): RunLimitReason | null {
  if (budget.runMaxActions !== null && seen.actions + 1 > budget.runMaxActions) {
    return 'run_action_cap';
  }
  if (
    budget.runMaxSpendMinor !== null &&
    amountMinor !== null &&
    seen.spent_minor + amountMinor > budget.runMaxSpendMinor
  ) {
    return 'run_spend_cap';
  }
  if (budget.runMaxMinutes !== null && seen.minutes >= budget.runMaxMinutes) {
    return 'run_time_cap';
  }
  return null;
}

export interface RunControlView {
  runId: string;
  stopped: { at: string; by: string; reason: string | null } | null;
  agents: {
    agent: string;
    actions: number;
    spentMinor: number;
    firstAt: string;
    lastAt: string;
    budget: {
      maxActions: number | null;
      maxSpendMinor: number | null;
      maxMinutes: number | null;
    };
  }[];
}

export class RunControlService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly eventLog: EventLog,
  ) {}

  // Stops one run: every later action that names it is blocked. The run
  // does not have to exist yet, so a run can be stopped before its first
  // action. Stopping twice changes nothing.
  async stop(
    tenantId: string,
    runId: string,
    actor: string,
    reason?: string,
  ): Promise<RunControlView> {
    const now = this.clock();
    await this.db.transaction(async (tx) => {
      const added = await tx
        .insert(runStops)
        .values({
          tenantId,
          runId,
          stoppedAt: now,
          stoppedBy: actor,
          reason: reason ?? null,
        })
        .onConflictDoNothing()
        .returning({ runId: runStops.runId });
      if (added.length === 0) return;
      await this.eventLog.append(tx, now, {
        tenantId,
        type: 'run.stopped',
        decisionId: null,
        payload: { run_id: runId, actor, reason: reason ?? null },
      });
    });
    return this.view(tenantId, runId);
  }

  // What the run has used, by agent, and whether it was stopped.
  async view(tenantId: string, runId: string): Promise<RunControlView> {
    const [stop] = await this.db
      .select()
      .from(runStops)
      .where(and(eq(runStops.tenantId, tenantId), eq(runStops.runId, runId)));
    const rows = await this.db
      .select({
        agent: agents.key,
        actions: runTotals.actions,
        spentMinor: runTotals.spentMinor,
        firstAt: runTotals.firstAt,
        lastAt: runTotals.lastAt,
        maxActions: agents.runMaxActions,
        maxSpendMinor: agents.runMaxSpendMinor,
        maxMinutes: agents.runMaxMinutes,
      })
      .from(runTotals)
      .innerJoin(agents, eq(agents.id, runTotals.agentId))
      .where(and(eq(runTotals.tenantId, tenantId), eq(runTotals.runId, runId)))
      .orderBy(asc(runTotals.firstAt));
    return {
      runId,
      stopped: stop
        ? { at: stop.stoppedAt.toISOString(), by: stop.stoppedBy, reason: stop.reason }
        : null,
      agents: rows.map((r) => ({
        agent: r.agent,
        actions: r.actions,
        spentMinor: Number(r.spentMinor),
        firstAt: r.firstAt.toISOString(),
        lastAt: r.lastAt.toISOString(),
        budget: {
          maxActions: r.maxActions,
          maxSpendMinor: r.maxSpendMinor,
          maxMinutes: r.maxMinutes,
        },
      })),
    };
  }
}
