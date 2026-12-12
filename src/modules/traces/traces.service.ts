import { and, asc, desc, eq, gt, inArray, lt, sql } from 'drizzle-orm';
import type { Clock } from '../../common/clock';
import { sha256 } from '../../common/hash';
import { rowsOf } from '../../db/rows';
import { runWithTenant } from '../../db/tenant-scope';
import {
  ConflictError,
  DomainError,
  ForbiddenError,
  NotFoundError,
} from '../../common/errors';
import {
  decisions,
  events,
  runStepContent,
  runSteps,
  runs,
  traceSettings,
  type RunStatus,
  type TraceContentMode,
  type StepKind,
  type StepText,
} from '../../db/schema';
import type { Db } from '../../db/types';
import { agentsHeldTo, type Principal } from '../auth/api-keys.service';
import type { EventLog } from '../decisions/event-log';
import type { RateLimiter } from '../limits/rate-limiter';
import {
  findingsOf,
  groupOf,
  screen,
  SCREENING_METHOD,
  type Finding,
} from '../screening/screening';
import {
  cleanAttributes,
  countCharacters,
  MAX_STORED_CHARS,
  runDigest,
  RUN_DIGEST_METHOD,
  type StoredStep,
} from './steps';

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
  // `text` is the text itself, sent only when the caller wants it screened
  // or stored. Without it, only the name, length and hash are known.
  io?: (StepText & { text?: string })[];
}

export interface IngestInput {
  run: { id: string; agent: string; name?: string | null; startedAt: Date };
  steps: StepInput[];
  // Closes the run after these steps.
  end?: { status: 'ok' | 'error' };
  // What to do with any text sent. screen (the default): read it for
  // secrets, personal data and injected wording, then drop it. store: also
  // keep it, if the tenant has turned storing on.
  content?: 'screen' | 'store';
}

export interface TraceSettings {
  contentMode: TraceContentMode;
  contentRetentionDays: number;
}

const DEFAULT_SETTINGS: TraceSettings = { contentMode: 'none', contentRetentionDays: 7 };
const DAY_MS = 24 * 60 * 60 * 1000;

export interface IngestResult {
  accepted: number;
  duplicates: number;
  rejected: { id: string; reason: string }[];
  // Attributes that were not on the allow-list and were dropped.
  droppedAttributes: number;
  // What became of the texts that were sent. `withheld` are texts that
  // would have been stored but carried a secret, so only their hash is kept.
  texts: { received: number; stored: number; withheld: number };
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
    // Text is kept only when the caller asks and the tenant has said yes.
    const settings =
      input.content === 'store' ? await this.settings(tenantId) : DEFAULT_SETTINGS;
    const store = input.content === 'store' && settings.contentMode === 'store';
    const expiresAt = new Date(now.getTime() + settings.contentRetentionDays * DAY_MS);
    const texts = { received: 0, stored: 0, withheld: 0 };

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
        const sent = (step.io ?? []).filter(
          (t): t is StepText & { text: string } => t.text !== undefined,
        );
        const problem = textProblem(sent);
        if (problem) {
          rejected.push({ id: step.id, reason: problem });
          continue;
        }
        // Every text that is sent is screened, kept or not. A text with a
        // secret in it is never kept.
        let read: ReturnType<typeof readTexts>;
        try {
          read = readTexts(sent);
        } catch (err) {
          console.error('trace text screening failed', err);
          rejected.push({ id: step.id, reason: 'screening_error' });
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
            screening: read.screening,
            source,
            apiKeyId: caller.keyId,
            receivedAt: now,
          })
          .onConflictDoNothing()
          .returning({ id: runSteps.id });
        if (inserted.length === 0) {
          duplicates++;
          continue;
        }
        accepted++;
        room--;
        texts.received += sent.length;
        if (!store) continue;
        texts.withheld += read.withSecret.size;
        const keep = sent.filter((t) => !read.withSecret.has(t.name));
        if (keep.length === 0) continue;
        await tx.insert(runStepContent).values(
          keep.map((t) => ({
            tenantId,
            runId: run.id,
            stepId: step.id,
            name: t.name,
            body: t.text,
            chars: t.chars,
            sha256: t.sha256,
            truncated: countCharacters(t.text) < t.chars,
            expiresAt,
            createdAt: now,
          })),
        );
        texts.stored += keep.length;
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
        texts,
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
    status: 'ok' | 'error' | 'abandoned',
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
    // Which texts are still kept. Not the text: that has its own route.
    const kept = new Set(
      (
        await this.db
          .select({ stepId: runStepContent.stepId, name: runStepContent.name })
          .from(runStepContent)
          .where(
            and(
              eq(runStepContent.tenantId, tenantId),
              eq(runStepContent.runId, runId),
              gt(runStepContent.expiresAt, this.clock()),
            ),
          )
      ).map((c) => `${c.stepId}\n${c.name}`),
    );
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
        io: s.io.map((t) => ({ ...t, stored: kept.has(`${s.id}\n${t.name}`) })),
        findings: findingsOf(s.screening),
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
      return {
        runId,
        sealed: false,
        ok: false,
        purged: false,
        problem: 'The run is not closed yet',
      };
    }
    if (run.purgedAt) {
      // Nothing is left to compare with the seal. The seal itself is in the
      // evidence log, and someone who kept an export can still check it.
      return {
        runId,
        sealed: true,
        ok: false,
        purged: true,
        eventSeq: run.closedEventSeq,
        digest: { sealed: run.digest, stored: run.digest, recomputed: null },
        problem: 'The steps were deleted after the retention period. The seal remains',
      };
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
      purged: false,
      eventSeq: run.closedEventSeq,
      digest: { sealed: sealedDigest, stored: run.digest, recomputed: now },
      problem: ok
        ? null
        : sealedDigest === null
          ? 'The run.closed event is missing from the evidence log'
          : 'The steps stored now do not match what was sealed',
    };
  }

  // The text kept for a run, for a person to read. Only what has not passed
  // its expiry, whether or not the purge has reached it yet.
  // Reading it is recorded in the evidence log, with who read it, because
  // this is a customer's prompts and documents. A read that finds no text
  // records nothing.
  async content(tenantId: string, runId: string, reader: string) {
    const now = this.clock();
    const rows = await this.db
      .select()
      .from(runStepContent)
      .where(
        and(
          eq(runStepContent.tenantId, tenantId),
          eq(runStepContent.runId, runId),
          gt(runStepContent.expiresAt, this.clock()),
        ),
      )
      .orderBy(asc(runStepContent.stepId), asc(runStepContent.name));
    if (rows.length > 0) {
      await this.db.transaction((tx) =>
        this.eventLog.append(tx, now, {
          tenantId,
          type: 'run.content_read',
          decisionId: null,
          payload: { run_id: runId, reader, texts: rows.length },
        }),
      );
    }
    return rows.map((c) => ({
      stepId: c.stepId,
      name: c.name,
      text: c.body,
      chars: c.chars,
      truncated: c.truncated,
      expiresAt: c.expiresAt.toISOString(),
    }));
  }

  async settings(tenantId: string): Promise<TraceSettings> {
    const [row] = await this.db
      .select()
      .from(traceSettings)
      .where(eq(traceSettings.tenantId, tenantId));
    return row
      ? { contentMode: row.contentMode, contentRetentionDays: row.contentRetentionDays }
      : DEFAULT_SETTINGS;
  }

  // Turns storing text on or off, and sets how long it is kept. Recorded in
  // the evidence log. Turning it off deletes what was kept, at once.
  async setSettings(
    tenantId: string,
    next: TraceSettings,
    actor: string,
  ): Promise<TraceSettings & { deleted: number }> {
    const now = this.clock();
    return this.db.transaction(async (tx) => {
      const [before] = await tx
        .select()
        .from(traceSettings)
        .where(eq(traceSettings.tenantId, tenantId));
      await tx
        .insert(traceSettings)
        .values({ tenantId, ...next, updatedAt: now })
        .onConflictDoUpdate({
          target: traceSettings.tenantId,
          set: { ...next, updatedAt: now },
        });
      let deleted = 0;
      if (next.contentMode === 'none') {
        deleted = (
          await tx
            .delete(runStepContent)
            .where(eq(runStepContent.tenantId, tenantId))
            .returning({ name: runStepContent.name })
        ).length;
      }
      await this.eventLog.append(tx, now, {
        tenantId,
        type: 'traces.settings_changed',
        decisionId: null,
        payload: {
          actor,
          content_mode: next.contentMode,
          content_retention_days: next.contentRetentionDays,
          previous_content_mode: before?.contentMode ?? DEFAULT_SETTINGS.contentMode,
          deleted_texts: deleted,
        },
      });
      return { ...next, deleted };
    });
  }

  // Deletes stored text past its expiry, for every tenant. Returns how many.
  async purgeExpired(): Promise<number> {
    const rows = rowsOf<{ removed: number }>(
      await this.db.execute(
        sql`select riskbound_purge_trace_content(${this.clock().toISOString()}::timestamptz) as removed`,
      ),
    );
    return Number(rows[0]?.removed ?? 0);
  }

  // Closes runs the caller never ended: open, and silent for `hours`. Each
  // is sealed as abandoned, so what did arrive is still fixed in the log.
  async closeStale(hours = 24, max = 200): Promise<number> {
    const cutoff = new Date(this.clock().getTime() - hours * 60 * 60 * 1000);
    const stale = rowsOf<{ tenant_id: string; id: string }>(
      await this.db.execute(
        sql`select * from riskbound_stale_open_runs(${cutoff.toISOString()}::timestamptz, ${max})`,
      ),
    );
    let closed = 0;
    for (const run of stale) {
      try {
        await runWithTenant(run.tenant_id, () =>
          this.db.transaction(async (tx) => {
            const [row] = await tx
              .select({ status: runs.status })
              .from(runs)
              .where(and(eq(runs.tenantId, run.tenant_id), eq(runs.id, run.id)))
              .for('no key update');
            if (row?.status !== 'open') return;
            await this.close(tx, run.tenant_id, run.id, 'abandoned', this.clock());
            closed++;
          }),
        );
      } catch (err) {
        // One tenant whose evidence cannot be signed must not stop the rest.
        console.error('closing a stale run failed', err);
      }
    }
    return closed;
  }

  // Deletes the steps of runs closed more than `days` ago, for every
  // tenant. The runs and their seals stay. 0 keeps everything.
  async purgeSteps(days: number, max = 500): Promise<number> {
    if (days <= 0) return 0;
    const cutoff = new Date(this.clock().getTime() - days * DAY_MS);
    const rows = rowsOf<{ purged: number }>(
      await this.db.execute(
        sql`select riskbound_purge_trace_steps(${cutoff.toISOString()}::timestamptz, ${max}) as purged`,
      ),
    );
    return Number(rows[0]?.purged ?? 0);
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
        screening: runSteps.screening,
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
      purgedAt: r.purgedAt?.toISOString() ?? null,
    };
  }

  // A gateway key, and an agent key that is bound, write only for their
  // agents (ADR 0012, 0034).
  private mayWriteFor(caller: Principal, agent: string): void {
    const heldTo = agentsHeldTo(caller);
    if (heldTo && !heldTo.includes(agent)) {
      throw new ForbiddenError(
        'agent_not_bound',
        `This ${caller.role} key is not bound to agent "${agent}"`,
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

// Why the texts of a step cannot be taken, or null. A text may be cut short
// by the caller, but never longer than it says, and when it is whole its
// hash must be the one stated.
function textProblem(sent: (StepText & { text: string })[]): string | null {
  for (const t of sent) {
    const length = countCharacters(t.text);
    if (length > MAX_STORED_CHARS) return 'text_too_long';
    if (length > t.chars) return 'text_longer_than_stated';
    if (length === t.chars && sha256(t.text) !== t.sha256) return 'text_hash_mismatch';
  }
  return null;
}

// Screens the texts of one step. Returns what to record on the step (codes
// and places, never text) and which texts carry a secret.
function readTexts(sent: (StepText & { text: string })[]): {
  screening: Record<string, unknown> | null;
  withSecret: Set<string>;
} {
  if (sent.length === 0) return { screening: null, withSecret: new Set() };
  const findings: Finding[] = [];
  const withSecret = new Set<string>();
  for (const t of sent) {
    const found = screen({}, { [t.name]: t.text }, { wording: false }).findings;
    findings.push(...found);
    if (found.some((f) => groupOf(f.code) === 'secrets')) withSecret.add(t.name);
  }
  return {
    screening: {
      method: SCREENING_METHOD,
      findings: findings.map((f) => ({ code: f.code, where: f.where, count: f.count })),
    },
    withSecret,
  };
}
