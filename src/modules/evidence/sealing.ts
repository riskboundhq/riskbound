import type { EvidenceEvent } from './verify';

// The port for sealing evidence outside the database (docs/adr/0009).
// Sealing is an Enterprise feature in ee/ (docs/adr/0018). Community has no
// implementation: the port is null, verify reports every event as unsealed,
// and the export lists no seals. Community never reads the seal tables.

export const EVIDENCE_SEALING = Symbol('EVIDENCE_SEALING');

// One seal: an object in the store that holds events firstSeq to lastSeq.
export interface SealRecord {
  objectKey: string;
  firstSeq: number;
  lastSeq: number;
  eventCount: number;
  prevHash: string;
  lastHash: string;
  store: string;
  location: string;
  versionId: string;
  checksumSha256: string;
  retainUntil: string;
  sealedAt: string;
}

// How sealing is going for a tenant.
export interface SealStatus {
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  failures: number;
  lastError: string | null;
  nextAttemptAt: string | null;
}

export type SealProblem =
  // The database lacks events that a seal holds: the newest were deleted.
  | 'sealed_events_missing'
  // An event that was sealed is different now.
  | 'sealed_event_changed'
  // The seal records do not follow on from each other.
  | 'seal_gap'
  // The store has a seal object with no record in the database.
  | 'seal_record_missing'
  // A seal record names an object or version the store does not have.
  | 'seal_object_missing'
  // A seal object does not match its record, its checksum or itself.
  | 'seal_object_mismatch'
  // The store could not be read, so the seals could not be checked.
  | 'seal_store_unavailable';

export interface SealFinding {
  problem: SealProblem;
  seq: number | null;
  detail: string;
}

export interface SealReport {
  // False when no seal store is configured. Then nothing below is checked.
  enabled: boolean;
  count: number;
  sealedThroughSeq: number | null;
  // Events written after the last seal. Not a failure: they wait for the
  // next run. Until then they are only as safe as signing makes them.
  unsealed: { fromSeq: number; toSeq: number; count: number } | null;
  store: {
    checked: boolean;
    objects: number;
    newestKey: string | null;
    error: string | null;
  };
  // How sealing is going: the last failure, if the last attempt failed.
  status: SealStatus | null;
  // Every problem found, first by sequence. Empty when the seals hold.
  findings: SealFinding[];
}

export interface EvidenceSealing {
  // Compares the tenant's events with its seals.
  check(tenantId: string, events: EvidenceEvent[]): Promise<SealReport>;
  // Every seal of the tenant's log, oldest first.
  seals(tenantId: string): Promise<SealRecord[]>;
  // Seals the tenant's unsealed events now. `ran` is false when another
  // server was sealing the same tenant at that moment.
  sealNow(tenantId: string): Promise<{ ran: boolean; sealed: SealRecord[] }>;
  status(tenantId: string): Promise<SealStatus | null>;
  readonly storeKind: string;
  readonly storeLocation: string;
  // The background schedule.
  start(): void;
  stop(): Promise<void>;
}

// The report when nothing is sealed: every event is unsealed, no finding.
export function disabledSealReport(events: EvidenceEvent[]): SealReport {
  const last = events.at(-1);
  return {
    enabled: false,
    count: 0,
    sealedThroughSeq: null,
    unsealed: last ? { fromSeq: 1, toSeq: last.seq, count: events.length } : null,
    store: { checked: false, objects: 0, newestKey: null, error: null },
    status: null,
    findings: [],
  };
}
