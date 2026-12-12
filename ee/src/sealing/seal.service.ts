import { and, asc, desc, eq, gt, sql } from 'drizzle-orm';
import type { Clock } from '../../../src/common/clock';
import { DomainError } from '../../../src/common/errors';
import { events } from '../../../src/db/schema';
import { evidenceSeals, evidenceSealStatus } from '../db/schema';
import { rowsOf } from '../../../src/db/rows';
import { runWithTenant } from '../../../src/db/tenant-scope';
import type { Db } from '../../../src/db/types';
import { toEvidenceEvent } from '../../../src/modules/evidence/rows';
import { GENESIS_HASH } from '../../../src/modules/evidence/verify';
import { failSpan, tracer } from '../../../src/modules/telemetry/telemetry';
import { buildSealObject, chainProblem, sealObjectKey } from './seal-format';
import type { SealStore } from './seal-store';
import type { SealRecord, SealStatus } from '../../../src/modules/evidence/sealing';

// Seals each tenant's evidence outside our database. On a schedule, and on
// demand for an admin, it takes the events not sealed yet, writes them as
// one object to the evidence bucket under Object Lock, and records the seal.
// Once sealed, deleting or changing those events in the database is caught
// by verify. See docs/adr/0009.
//
// Sealing reads events and never locks the tenant row, so it does not hold
// up decisions. A failed seal is recorded in evidence_seal_status, logged,
// and retried with a backoff.

// Keeps two servers from sealing the same tenant at once. The second one
// skips that tenant until the next run.
const SEAL_LOCK = 731_022;

const DAY_MS = 86_400_000;

export interface SealOptions {
  prefix: string;
  retentionDays: number;
  maxEventsPerSeal: number;
  // Backoff after a failure: base * 2^(failures-1), capped.
  retryBaseSeconds?: number;
  retryMaxSeconds?: number;
}

export interface SealRun {
  // False when another server was sealing this tenant at the same moment.
  ran: boolean;
  sealed: SealRecord[];
}

// A seal could not be written. 503, because it is the store or the network,
// and the next run tries again.
export class SealFailedError extends DomainError {
  constructor(message: string) {
    super('seal_failed', message, 503);
  }
}

export class SealService {
  private readonly retryBaseMs: number;
  private readonly retryMaxMs: number;

  constructor(
    private readonly db: Db,
    readonly store: SealStore,
    private readonly clock: Clock,
    readonly options: SealOptions,
  ) {
    this.retryBaseMs = (options.retryBaseSeconds ?? 60) * 1000;
    this.retryMaxMs = (options.retryMaxSeconds ?? 3600) * 1000;
  }

  // Seals everything the tenant has not sealed yet, one object per
  // maxEventsPerSeal events. A failure is recorded and thrown.
  async sealTenant(tenantId: string): Promise<SealRun> {
    const sealed: SealRecord[] = [];
    try {
      for (;;) {
        const step = await this.sealNext(tenantId);
        if (step === 'busy') return { ran: false, sealed };
        if (step === null) break;
        sealed.push(step);
      }
    } catch (err) {
      await this.recordFailure(tenantId, err);
      throw new SealFailedError(
        `Sealing failed: ${errorText(err)}. It is retried automatically`,
      );
    }
    await this.recordSuccess(tenantId, sealed.length > 0);
    return { ran: true, sealed };
  }

  // Seals every tenant that has unsealed events and is not waiting out a
  // backoff. This is the scheduled job. One tenant failing does not stop
  // the others.
  async sealDue(): Promise<{ tenants: number; seals: number; failed: number }> {
    const now = this.clock();
    // The one query that looks across tenants. It reads only tenant ids,
    // through a function, since row-level security hides other tenants
    // (docs/adr/0015). All the work after it is per tenant.
    const due = rowsOf<{ id: string }>(
      await this.db.execute(
        sql`select riskbound_tenants_due_for_seal(${now.toISOString()}::timestamptz) as id`,
      ),
    );

    let seals = 0;
    let failed = 0;
    for (const { id } of due) {
      try {
        seals += (await runWithTenant(id, () => this.sealTenant(id))).sealed.length;
      } catch (err) {
        failed += 1;
        console.warn(
          `evidence not sealed for an organisation (${id})`,
          err instanceof Error ? err.message : err,
        );
      }
    }
    return { tenants: due.length, seals, failed };
  }

  async seals(tenantId: string): Promise<SealRecord[]> {
    const rows = await this.db
      .select()
      .from(evidenceSeals)
      .where(eq(evidenceSeals.tenantId, tenantId))
      .orderBy(asc(evidenceSeals.lastSeq));
    return rows.map(toRecord);
  }

  async status(tenantId: string): Promise<SealStatus | null> {
    const [row] = await this.db
      .select()
      .from(evidenceSealStatus)
      .where(eq(evidenceSealStatus.tenantId, tenantId));
    if (!row) return null;
    return {
      lastAttemptAt: row.lastAttemptAt?.toISOString() ?? null,
      lastSuccessAt: row.lastSuccessAt?.toISOString() ?? null,
      failures: row.failures,
      lastError: row.lastError,
      nextAttemptAt: row.nextAttemptAt?.toISOString() ?? null,
    };
  }

  // Seals the next run of unsealed events. Null when there is nothing to
  // seal, 'busy' when another server holds this tenant's seal lock.
  private sealNext(tenantId: string): Promise<SealRecord | null | 'busy'> {
    return tracer().startActiveSpan('riskbound.seal', async (span) => {
      span.setAttribute('riskbound.tenant_id', tenantId);
      try {
        const result = await this.db.transaction(async (tx) => {
          const locked = await tx.execute(
            sql`select pg_try_advisory_xact_lock(${SEAL_LOCK}, hashtext(${tenantId})) as locked`,
          );
          const row = (locked as unknown as { rows: { locked: boolean }[] }).rows[0];
          if (!row?.locked) return 'busy' as const;

          const [last] = await tx
            .select()
            .from(evidenceSeals)
            .where(eq(evidenceSeals.tenantId, tenantId))
            .orderBy(desc(evidenceSeals.lastSeq))
            .limit(1);
          const afterSeq = last?.lastSeq ?? 0;
          const prevHash = last?.lastHash ?? GENESIS_HASH;

          const rows = await tx
            .select()
            .from(events)
            .where(and(eq(events.tenantId, tenantId), gt(events.seq, afterSeq)))
            .orderBy(asc(events.seq))
            .limit(this.options.maxEventsPerSeal);
          if (rows.length === 0) return null;
          const batch = rows.map(toEvidenceEvent);

          // Never seal a chain that does not add up: that would put a
          // tampered record beyond anyone's reach. Verify says what is wrong.
          const problem = chainProblem(batch, afterSeq + 1, prevHash);
          if (problem) throw new Error(`refusing to seal: ${problem}`);

          const firstSeq = batch[0]!.seq;
          const lastEvent = batch.at(-1)!;
          const body = buildSealObject(tenantId, prevHash, batch);
          const key = sealObjectKey(
            this.options.prefix,
            tenantId,
            firstSeq,
            lastEvent.seq,
          );
          const now = this.clock();
          const retainUntil = new Date(
            now.getTime() + this.options.retentionDays * DAY_MS,
          );
          const stored = await this.store.put(key, body, retainUntil);

          const [inserted] = await tx
            .insert(evidenceSeals)
            .values({
              tenantId,
              firstSeq,
              lastSeq: lastEvent.seq,
              eventCount: batch.length,
              prevHash,
              lastHash: lastEvent.hash,
              store: this.store.kind,
              location: this.store.location,
              objectKey: key,
              versionId: stored.versionId,
              checksumSha256: stored.checksumSha256,
              retainUntil,
              createdAt: now,
            })
            .returning();
          return toRecord(inserted!);
        });
        if (result && result !== 'busy') {
          span.setAttributes({
            'riskbound.seal.first_seq': result.firstSeq,
            'riskbound.seal.last_seq': result.lastSeq,
          });
        }
        span.setAttribute(
          'riskbound.seal.result',
          result === null ? 'nothing' : result === 'busy' ? 'busy' : 'sealed',
        );
        return result;
      } catch (err) {
        failSpan(span, err);
        throw err;
      } finally {
        span.end();
      }
    });
  }

  private async recordSuccess(tenantId: string, sealedSomething: boolean) {
    const now = this.clock();
    const values = {
      lastAttemptAt: now,
      failures: 0,
      lastError: null,
      nextAttemptAt: null,
      ...(sealedSomething ? { lastSuccessAt: now } : {}),
    };
    await this.db
      .insert(evidenceSealStatus)
      .values({ tenantId, ...values })
      .onConflictDoUpdate({ target: evidenceSealStatus.tenantId, set: values });
  }

  private async recordFailure(tenantId: string, err: unknown) {
    const now = this.clock();
    const text = errorText(err);
    console.error(`evidence sealing failed for tenant ${tenantId}: ${text}`);
    try {
      const [current] = await this.db
        .select({ failures: evidenceSealStatus.failures })
        .from(evidenceSealStatus)
        .where(eq(evidenceSealStatus.tenantId, tenantId));
      const failures = (current?.failures ?? 0) + 1;
      const delay = Math.min(this.retryBaseMs * 2 ** (failures - 1), this.retryMaxMs);
      const values = {
        lastAttemptAt: now,
        failures,
        lastError: text,
        nextAttemptAt: new Date(now.getTime() + delay),
      };
      await this.db
        .insert(evidenceSealStatus)
        .values({ tenantId, ...values })
        .onConflictDoUpdate({ target: evidenceSealStatus.tenantId, set: values });
    } catch (statusErr) {
      // The log line above still says it failed.
      console.error('could not record the seal failure', statusErr);
    }
  }
}

function toRecord(r: typeof evidenceSeals.$inferSelect): SealRecord {
  return {
    objectKey: r.objectKey,
    firstSeq: r.firstSeq,
    lastSeq: r.lastSeq,
    eventCount: r.eventCount,
    prevHash: r.prevHash,
    lastHash: r.lastHash,
    store: r.store,
    location: r.location,
    versionId: r.versionId,
    checksumSha256: r.checksumSha256,
    retainUntil: r.retainUntil.toISOString(),
    sealedAt: r.createdAt.toISOString(),
  };
}

function errorText(err: unknown): string {
  const text = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return text.slice(0, 500);
}
