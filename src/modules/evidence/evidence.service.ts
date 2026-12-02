import { and, asc, eq, isNotNull, sql } from 'drizzle-orm';
import type { Clock } from '../../common/clock';
import { events } from '../../db/schema';
import type { Db } from '../../db/types';
import { toEvidenceEvent } from './rows';
import { disabledSealReport, type EvidenceSealing, type SealReport } from './sealing';
import type { SigningKeyStore } from './signing-keys';
import {
  GENESIS_HASH,
  KEY_WINDOW_GRACE_MS,
  verifyEvidence,
  type EvidenceEvent,
  type EvidenceReport,
  type KnownSigningKey,
} from './verify';

export const EVIDENCE = Symbol('EVIDENCE');

const EXPORT_FORMAT = 'riskbound-evidence-v1';

export interface EvidenceExportHeader {
  kind: 'header';
  format: typeof EXPORT_FORMAT;
  tenant_id: string;
  exported_at: string;
  event_count: number;
  genesis_hash: string;
  // What each signature covers, so a reader does not have to guess.
  signed_message: string;
  // Every key id that signed an event in this export.
  key_ids: string[];
  // The public key for each key id above, current or retired, as this
  // server knows it, with the period it was in use. A verifier should use
  // keys it got some other way, and can compare them with these.
  keys: {
    key_id: string;
    algorithm: string;
    public_key_pem: string;
    first_used_at: string | null;
    retired_at: string | null;
  }[];
  // How far an event may fall outside its key's period and still verify.
  key_window_grace_seconds: number;
  // Every seal of this log written outside our database, oldest first. Each
  // names an object in the evidence bucket that holds events first_seq to
  // last_seq. Compare them with the objects themselves.
  seals: {
    object_key: string;
    store: string;
    location: string;
    version_id: string;
    first_seq: number;
    last_seq: number;
    event_count: number;
    prev_hash: string;
    last_hash: string;
    checksum_sha256: string;
    retain_until: string;
    sealed_at: string;
  }[];
}

// The chain and signature report, plus what the seals say.
export interface VerifyReport extends EvidenceReport {
  seals: SealReport;
}

// Reads a tenant's evidence back out: to check it, and to hand it to someone
// who checks it without us.
export class EvidenceService {
  constructor(
    private readonly db: Db,
    private readonly signingKeys: SigningKeyStore,
    private readonly clock: Clock,
    // Null when no seal store is configured, and always in Community.
    private readonly sealing: EvidenceSealing | null = null,
  ) {}

  // The chain, every signature and its key's period, then the seals. A
  // seal problem makes `ok` false only if nothing earlier in the log did,
  // and every seal problem is listed under `seals.findings`.
  async verify(tenantId: string): Promise<VerifyReport> {
    const rows = await this.load(tenantId);
    const report = verifyEvidence(rows, await this.keysFor(rows));
    const seals = this.sealing
      ? await this.sealing.check(tenantId, rows)
      : disabledSealReport(rows);
    const first = seals.findings[0];
    if (report.ok && first) {
      return {
        ...report,
        ok: false,
        brokenAtSeq: first.seq,
        problem: first.problem,
        seals,
      };
    }
    return { ...report, seals };
  }

  // JSON lines: one header line, then one line per event in order. Loads the
  // whole log into memory, which is fine at current volumes. Streaming is
  // the known next step.
  async exportLines(tenantId: string): Promise<string> {
    const rows = await this.load(tenantId);
    const keys = await this.keysFor(rows);
    const header: EvidenceExportHeader = {
      kind: 'header',
      format: EXPORT_FORMAT,
      tenant_id: tenantId,
      exported_at: this.clock().toISOString(),
      event_count: rows.length,
      genesis_hash: GENESIS_HASH,
      signed_message: 'the 32 bytes of the event hash, hex-decoded',
      key_ids: keyIdsOf(rows),
      keys: keys.map((k) => ({
        key_id: k.keyId,
        algorithm: k.algorithm,
        public_key_pem: k.publicKeyPem,
        first_used_at: k.firstUsedAt ?? null,
        retired_at: k.retiredAt ?? null,
      })),
      key_window_grace_seconds: KEY_WINDOW_GRACE_MS / 1000,
      seals: (this.sealing ? await this.sealing.seals(tenantId) : []).map((s) => ({
        object_key: s.objectKey,
        store: s.store,
        location: s.location,
        version_id: s.versionId,
        first_seq: s.firstSeq,
        last_seq: s.lastSeq,
        event_count: s.eventCount,
        prev_hash: s.prevHash,
        last_hash: s.lastHash,
        checksum_sha256: s.checksumSha256,
        retain_until: s.retainUntil,
        sealed_at: s.sealedAt,
      })),
    };
    const lines = [header, ...rows.map((r) => ({ kind: 'event' as const, ...r }))];
    return lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
  }

  // The keys that signed this tenant's events, each with the period it was
  // in use and the events it signed. Only keys the tenant's own events name
  // are read (ADR 0007 addendum). `current` is the key servers sign with
  // now; a retired key still verifies the events of its period.
  async keys(tenantId: string) {
    const used = await this.db
      .select({
        keyId: events.signingKeyId,
        count: sql<number>`count(*)::int`,
        firstSeq: sql<unknown>`min(${events.seq})`,
        lastSeq: sql<unknown>`max(${events.seq})`,
        firstAt: sql<unknown>`min(${events.createdAt})`,
        lastAt: sql<unknown>`max(${events.createdAt})`,
      })
      .from(events)
      .where(and(eq(events.tenantId, tenantId), isNotNull(events.signingKeyId)))
      .groupBy(events.signingKeyId);
    const known = await this.signingKeys.find(
      used.flatMap((u) => (u.keyId ? [u.keyId] : [])),
    );
    const [unsigned] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(events)
      .where(and(eq(events.tenantId, tenantId), sql`${events.signingKeyId} is null`));
    return {
      unsignedEvents: unsigned?.count ?? 0,
      keyWindowGraceSeconds: KEY_WINDOW_GRACE_MS / 1000,
      keys: used
        .map((u) => {
          const key = known.find((k) => k.keyId === u.keyId);
          return {
            keyId: u.keyId!,
            // False when an event names a key this server does not know.
            known: Boolean(key),
            algorithm: key?.algorithm ?? null,
            publicKeyPem: key?.publicKeyPem ?? null,
            firstUsedAt: key?.firstUsedAt ?? null,
            retiredAt: key?.retiredAt ?? null,
            current: Boolean(key) && !key?.retiredAt,
            events: u.count,
            firstSeq: Number(u.firstSeq),
            lastSeq: Number(u.lastSeq),
            firstEventAt: new Date(u.firstAt as string).toISOString(),
            lastEventAt: new Date(u.lastAt as string).toISOString(),
          };
        })
        .sort((a, b) => a.firstSeq - b.firstSeq),
    };
  }

  private async load(tenantId: string): Promise<EvidenceEvent[]> {
    const rows = await this.db
      .select()
      .from(events)
      .where(eq(events.tenantId, tenantId))
      .orderBy(asc(events.seq));
    return rows.map(toEvidenceEvent);
  }

  // Each event is checked against the key it names, current or retired.
  // A key id the store does not know is left out, so its events show as
  // `unknown_key`.
  private keysFor(rows: EvidenceEvent[]): Promise<KnownSigningKey[]> {
    return this.signingKeys.find(keyIdsOf(rows));
  }
}

function keyIdsOf(rows: EvidenceEvent[]): string[] {
  return [...new Set(rows.flatMap((r) => (r.key_id ? [r.key_id] : [])))].sort();
}
