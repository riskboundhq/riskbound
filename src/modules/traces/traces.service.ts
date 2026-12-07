import { and, asc, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import type { Clock } from '../../common/clock';
import {
  ConflictError,
  DomainError,
  ForbiddenError,
  NotFoundError,
} from '../../common/errors';
import {
  decisions,
  events,
  runSteps,
  runs,
  type RunStatus,
  type StepKind,
  type StepText,
} from '../../db/schema';
import type { Db } from '../../db/types';
import type { Principal } from '../auth/api-keys.service';
import type { EventLog } from '../decisions/event-log';
import type { RateLimiter } from '../limits/rate-limiter';
import { findingsOf } from '../screening/screening';
import { cleanAttributes, runDigest, RUN_DIGEST_METHOD, type StoredStep } from './steps';

export const TRACES = Symbol('TRACES');

// At most this many steps in one run. A run that needs more is a loop.
export const MAX_STEPS_PER_RUN = 2000;
// Ingest calls per key per minute. Steps do not count toward the monthly
// allowance, so this is what keeps a runaway caller from filling the table.
const INGEST_CALLS_PER_MINUTE = 600;

export class TooManyRequestsError extends DomainError {
  constructor() {
    super('rate_limited', 'Too many trace requests. Try again in a minute.', 429);
  }
}

export interface StepInput {
  id: string;
  parentId?: string | null;
  seq: number;
  kind: StepKind;
  name: string;
  status: 'ok' | 'error';
  startedAt: Date;
  endedAt: Date;
  attrs?: Record<string, unknown>;
  io?: StepText[];
}

export interface IngestInput {
  run: { id: string; agent: string; name?: string | null; startedAt: Date };
  steps: StepInput[];
  // Closes the run after these steps.
  end?: { status: 'ok' | 'error' };
}

export interface IngestResult {
  accepted: number;
  duplicates: number;
  rejected: { id: string; reason: string }[];
  // Attributes that were not on the allow-list and were dropped.
  droppedAttributes: number;
  run: { id: string; status: RunStatus; digest: string | null };
}

// Traces: the steps of an agent run, as reported, tied to the decisions
// made in it, and sealed with a digest in the evidence log when the run
// ends. See docs/adr/0029.
//
// A trace is a record, never an input. Nothing here is read by the decision
// pipeline, so a lost or late step can never let an action through.
export class TracesService {
  constructor(
    private readonly db: Db,
    private readonly eventLog: EventLog,
    private readonly limiter: RateLimiter,
    private readonly clock: Clock,
  ) {}

  // Stores steps of a run. Safe to send twice: a step that is already there
  // is counted as a duplicate and left as it was.
  async ingest(
    tenantId: string,
    input: IngestInput,
    caller: Principal,
  ): Promise<IngestResult> {
    this.mayWriteFor(caller, input.run.agent);
    await this.admit(tenantId, caller);
    const source = caller.role === 'gateway' ? 'gateway' : 'sdk';
    const now = this.clock();

    return this.db.transaction(async (tx) => {
      await tx
        .insert(runs)
        .values({
          tenantId,
          id: input.run.id,
          agentKey: input.run.agent,
          name: input.run.name ?? null,
          startedAt: input.run.startedAt,
          createdAt: now,
        })
        .onConflictDoNothing();
      // The lock makes writers of one run take turns, so a step cannot slip
      // in while the run is being closed.
      const [run] = await tx
        .select()
        .from(runs)
        .where(and(eq(runs.tenantId, tenantId), eq(runs.id, input.run.id)))
        .for('no key update');
      if (!run) throw new NotFoundError('run');
      if (run.agentKey !== input.run.agent) {
        throw new ConflictError(`Run ${run.id} belongs to agent "${run.agentKey}"`);
      }

      const rejected: IngestResult['rejected'] = [];
      let accepted = 0;
      let duplicates = 0;
      let droppedAttributes = 0;
      let room = MAX_STEPS_PER_RUN - run.stepCount;

      for (const step of input.steps) {
        if (run.status !== 'open') {
          rejected.push({ id: step.id, reason: 'run_closed' });
          continue;
        }
        if (step.endedAt < step.startedAt) {
          rejected.push({ id: step.id, reason: 'ends_before_it_starts' });
          continue;
        }
        if (room <= 0) {
          rejected.push({ id: step.id, reason: 'run_full' });
          continue;
        }
        const { attrs, dropped } = cleanAttributes(step.attrs ?? {});
        droppedAttributes += dropped;
        const inserted = await tx
          .insert(runSteps)
          .values({
            tenantId,
            runId: run.id,
            id: step.id,
            parentId: step.parentId ?? null,
            seq: step.seq,
            kind: step.kind,
            name: step.name,
            status: step.status,
            startedAt: step.startedAt,
            endedAt: step.endedAt,
            attrs,
            io: (step.io ?? []).map((t) => ({
              name: t.name,
              chars: t.chars,
              sha256: t.sha256,
            })),
            source,
            apiKeyId: caller.keyId,
            receivedAt: now,
          })
          .onConflictDoNothing()
          .returning({ id: runSteps.id });
        if (inserted.length === 0) duplicates++;
        else {
          accepted++;
          room--;
        }
      }

      if (accepted > 0) {
        await tx
          .update(runs)
          .set({ stepCount: run.stepCount + accepted })
          .where(and(eq(runs.tenantId, tenantId), eq(runs.id, run.id)));
      }

      let status = run.status;
      let digest = run.digest;
      if (input.end && run.status === 'open') {
        ({ status, digest } = await this.close(
          tx,
          tenantId,
          run.id,
          input.end.status,
          now,
        ));
      }
      return {
        accepted,
        duplicates,
        rejected,
        droppedAttributes,
        run: { id: run.id, status, digest },
      };
    });
  }

  // Closes a run and seals it. Asking again returns the same digest.
  async end(
    tenantId: string,
    runId: string,
    status: 'ok' | 'error',
    caller: Principal,
  ): Promise<{ id: string; status: RunStatus; digest: string | null }> {
    await this.admit(tenantId, caller);
    const now = this.clock();
    return this.db.transaction(async (tx) => {
      const [run] = await tx
        .select()
        .from(runs)
        .where(and(eq(runs.tenantId, tenantId), eq(runs.id, runId)))
        .for('no key update');
      if (!run) throw new NotFoundError('run');
      this.mayWriteFor(caller, run.agentKey);
      if (run.status !== 'open') {
        return { id: run.id, status: run.status, digest: run.digest };
      }
      return { id: run.id, ...(await this.close(tx, tenantId, run.id, status, now)) };
    });
  }

  // Must run inside the transaction that holds the run's lock. Computes the
  // digest, appends run.closed to the evidence log and marks the run closed,
  // all or nothing.
  private async close(
    tx: Db,
    tenantId: string,
    runId: string,
    status: 'ok' | 'error',
    now: Date,
  ): Promise<{ status: RunStatus; digest: string }> {
    const [run] = await tx
      .select()
      .from(runs)
      .where(and(eq(runs.tenantId, tenantId), eq(runs.id, runId)));
    const steps = await this.stepsOf(tx, tenantId, runId);
    const decisionIds = (
      await tx
        .select({ id: decisions.id })
        .from(decisions)
        .where(and(eq(decisions.tenantId, tenantId), eq(decisions.runId, runId)))
    ).map((d) => d.id);
    const endedAt = new Date(now.getTime());
    const digest = runDigest(
      {
        id: runId,
        agent: run!.agentKey,
        name: run!.name,
        status,
        startedAt: run!.startedAt,
        endedAt,
      },
      steps,
      decisionIds,
    );
    const event = await this.eventLog.append(tx, now, {
      tenantId,
      type: 'run.closed',
      decisionId: null,
      payload: {
        run_id: runId,
        agent: run!.agentKey,
        status,
        steps: steps.length,
        decision_ids: [...decisionIds].sort(),
        digest,
        digest_method: RUN_DIGEST_METHOD,
        started_at: run!.startedAt.toISOString(),
        ended_at: endedAt.toISOString(),
      },
    });
    await tx
      .update(runs)
      .set({ status, endedAt, digest, closedEventSeq: event.seq })
      .where(and(eq(runs.tenantId, tenantId), eq(runs.id, runId)));
    return { status, digest };
  }

  // Runs, newest first. `before` is the startedAt of the last row shown.
  async list(
    tenantId: string,
    options: { limit: number; before?: Date; agent?: string },
  ) {
    const filters = [eq(runs.tenantId, tenantId)];
    if (options.before) filters.push(lt(runs.startedAt, options.before));
    if (options.agent) filters.push(eq(runs.agentKey, options.agent));
    const rows = await this.db
      .select()
      .from(runs)
      .where(and(...filters))
      .orderBy(desc(runs.startedAt), desc(runs.id))
      .limit(options.limit);
    if (rows.length === 0) return [];

    // What the decisions of each run came to, for the list.
    const outcomes = await this.db
      .select({
        runId: decisions.runId,
        outcome: decisions.outcome,
        count: sql<number>`count(*)::int`,
      })
      .from(decisions)
      .where(
        and(
          eq(decisions.tenantId, tenantId),
          inArray(
            decisions.runId,
            rows.map((r) => r.id),
          ),
        ),
      )
      .groupBy(decisions.runId, decisions.outcome);

    return rows.map((r) => {
      const mine = outcomes.filter((o) => o.runId === r.id);
      return {
        ...this.runView(r),
        decisions: Object.fromEntries(mine.map((o) => [o.outcome, o.count])),
      };
    });
  }

  // One run: its steps in order and the decisions made in it.
  async get(tenantId: string, runId: string) {
    const [run] = await this.db
      .select()
      .from(runs)
      .where(and(eq(runs.tenantId, tenantId), eq(runs.id, runId)));
    const made = await this.db
      .select({
        id: decisions.id,
        stepId: decisions.stepId,
        tool: decisions.tool,
        outcome: decisions.outcome,
        status: decisions.status,
        reasons: decisions.reasons,
        policyVersion: decisions.policyVersion,
        amountMinor: decisions.amountMinor,
        currency: decisions.currency,
        screening: decisions.screening,
        agent: decisions.agentKey,
        createdAt: decisions.createdAt,
      })
      .from(decisions)
      .where(and(eq(decisions.tenantId, tenantId), eq(decisions.runId, runId)))
      .orderBy(asc(decisions.createdAt));
    // A run whose steps never arrived still shows its decisions.
    if (!run && made.length === 0) throw new NotFoundError('run');

    const steps = run ? await this.stepsOf(this.db, tenantId, runId) : [];
    return {
      run: run ? this.runView(run) : null,
      steps: steps.map((s) => ({
        id: s.id,
        parentId: s.parentId,
        seq: s.seq,
        kind: s.kind,
        name: s.name,
        status: s.status,
        startedAt: s.startedAt.toISOString(),
        endedAt: s.endedAt.toISOString(),
        attrs: s.attrs,
        io: s.io,
        source: s.source,
      })),
      decisions: made.map(({ screening, createdAt, ...d }) => ({
        ...d,
        findings: findingsOf(screening),
        createdAt: createdAt.toISOString(),
      })),
    };
  }

  // Checks a closed run against the evidence log: the digest of the rows as
  // they are now, the digest stored on the run, and the one in the signed
  // run.closed event must all be the same.
  async verify(tenantId: string, runId: string) {
    const [run] = await this.db
      .select()
      .from(runs)
      .where(and(eq(runs.tenantId, tenantId), eq(runs.id, runId)));
    if (!run) throw new NotFoundError('run');
    if (run.status === 'open' || !run.endedAt || run.closedEventSeq === null) {
      return { runId, sealed: false, ok: false, problem: 'The run is not closed yet' };
    }
    const steps = await this.stepsOf(this.db, tenantId, runId);
    const [event] = await this.db
      .select({ payload: events.payload, type: events.type })
      .from(events)
      .where(and(eq(events.tenantId, tenantId), eq(events.seq, run.closedEventSeq)));
    const sealedDigest =
      event?.type === 'run.closed' && event.payload.run_id === runId
        ? String(event.payload.digest)
        : null;
    const decisionIds = Array.isArray(event?.payload.decision_ids)
      ? (event.payload.decision_ids as string[])
      : [];
    const now = runDigest(
      {
        id: run.id,
        agent: run.agentKey,
        name: run.name,
        status: run.status,
        startedAt: run.startedAt,
        endedAt: run.endedAt,
      },
      steps,
      decisionIds,
    );
    const ok = sealedDigest !== null && sealedDigest === now && run.digest === now;
    return {
      runId,
      sealed: true,
      ok,
      eventSeq: run.closedEventSeq,
      digest: { sealed: sealedDigest, stored: run.digest, recomputed: now },
      problem: ok
        ? null
        : sealedDigest === null
          ? 'The run.closed event is missing from the evidence log'
          : 'The steps stored now do not match what was sealed',
    };
  }

  private async stepsOf(db: Db, tenantId: string, runId: string): Promise<StoredStep[]> {
    return db
      .select({
        id: runSteps.id,
        parentId: runSteps.parentId,
        seq: runSteps.seq,
        kind: runSteps.kind,
        name: runSteps.name,
        status: runSteps.status,
        startedAt: runSteps.startedAt,
        endedAt: runSteps.endedAt,
        attrs: runSteps.attrs,
        io: runSteps.io,
        source: runSteps.source,
        apiKeyId: runSteps.apiKeyId,
      })
      .from(runSteps)
      .where(and(eq(runSteps.tenantId, tenantId), eq(runSteps.runId, runId)))
      .orderBy(asc(runSteps.seq), asc(runSteps.id));
  }

  private runView(r: typeof runs.$inferSelect) {
    return {
      id: r.id,
      agent: r.agentKey,
      name: r.name,
      status: r.status,
      startedAt: r.startedAt.toISOString(),
      endedAt: r.endedAt?.toISOString() ?? null,
      steps: r.stepCount,
      digest: r.digest,
      closedEventSeq: r.closedEventSeq,
    };
  }

  // A gateway key writes only for the agents it is bound to (ADR 0012).
  private mayWriteFor(caller: Principal, agent: string): void {
    if (caller.role === 'gateway' && !caller.agents.includes(agent)) {
      throw new ForbiddenError(
        'agent_not_bound',
        `This gateway key is not bound to agent "${agent}"`,
      );
    }
  }

  private async admit(tenantId: string, caller: Principal): Promise<void> {
    const within = await this.limiter.hit(
      `traces:${tenantId}:${caller.keyId}`,
      INGEST_CALLS_PER_MINUTE,
      60,
    );
    if (!within) throw new TooManyRequestsError();
  }
}
