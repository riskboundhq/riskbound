import {
  hashEvidenceEvent,
  type EvidenceEvent,
} from '../../../src/modules/evidence/verify';

// What one sealed object holds. JSON lines: one header line, then one line
// per event, in the same shape as the export. Nothing in it depends on when
// it was written, so the same events always make the same bytes, and a
// retry writes exactly what the first attempt wrote. See docs/adr/0009.

const SEAL_FORMAT = 'riskbound-evidence-seal-v1';

export interface SealHeader {
  kind: 'seal';
  format: typeof SEAL_FORMAT;
  tenant_id: string;
  first_seq: number;
  last_seq: number;
  event_count: number;
  // The hash before first_seq. It ties this object to the one before it.
  prev_hash: string;
  // The hash of the event at last_seq. With the chain, it pins every event
  // from 1 to last_seq.
  last_hash: string;
}

export interface SealObject {
  header: SealHeader;
  events: EvidenceEvent[];
}

// Sorts by tenant, then sequence, so the newest seal of a tenant is the
// last key under its prefix.
export function sealObjectKey(
  prefix: string,
  tenantId: string,
  firstSeq: number,
  lastSeq: number,
): string {
  const pad = (n: number) => String(n).padStart(12, '0');
  return `${prefix}${tenantId}/${pad(firstSeq)}-${pad(lastSeq)}.jsonl`;
}

export function tenantPrefix(prefix: string, tenantId: string): string {
  return `${prefix}${tenantId}/`;
}

export function buildSealObject(
  tenantId: string,
  prevHash: string,
  events: EvidenceEvent[],
): Buffer {
  const first = events[0]!;
  const last = events.at(-1)!;
  const header: SealHeader = {
    kind: 'seal',
    format: SEAL_FORMAT,
    tenant_id: tenantId,
    first_seq: first.seq,
    last_seq: last.seq,
    event_count: events.length,
    prev_hash: prevHash,
    last_hash: last.hash,
  };
  const lines = [header, ...events.map((e) => ({ kind: 'event' as const, ...e }))];
  return Buffer.from(lines.map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf8');
}

export function parseSealObject(body: Buffer | string): SealObject {
  const lines = body
    .toString()
    .split('\n')
    .filter((l) => l.trim() !== '');
  const header = JSON.parse(lines[0] ?? '{}') as SealHeader;
  if (header.kind !== 'seal' || header.format !== SEAL_FORMAT) {
    throw new Error(`Not a ${SEAL_FORMAT} object`);
  }
  const events = lines.slice(1).map((line) => {
    const { kind, ...event } = JSON.parse(line) as EvidenceEvent & { kind: string };
    if (kind !== 'event') throw new Error('A seal object line is not an event');
    return event as EvidenceEvent;
  });
  return { header, events };
}

// Checks that a run of events continues the chain from prevHash with no
// gap. Returns what is wrong, or null. Used before sealing, so a broken
// chain is never sealed as if it were sound, and to check a seal object.
export function chainProblem(
  events: EvidenceEvent[],
  firstSeq: number,
  prevHash: string,
): string | null {
  let expectedSeq = firstSeq;
  let prev = prevHash;
  for (const e of events) {
    if (e.seq !== expectedSeq) return `expected event ${expectedSeq}, found ${e.seq}`;
    if (e.prev_hash !== prev) return `event ${e.seq} does not follow the event before it`;
    if (hashEvidenceEvent(e, prev) !== e.hash)
      return `event ${e.seq} does not match its hash`;
    prev = e.hash;
    expectedSeq += 1;
  }
  return null;
}
