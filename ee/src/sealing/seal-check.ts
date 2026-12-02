import { canonicalJson } from '../../../src/common/hash';
import { GENESIS_HASH, type EvidenceEvent } from '../../../src/modules/evidence/verify';
import {
  chainProblem,
  parseSealObject,
  tenantPrefix,
  type SealObject,
} from './seal-format';
import type { SealStore } from './seal-store';
import type {
  SealFinding,
  SealProblem,
  SealRecord,
  SealReport,
  SealStatus,
} from '../../../src/modules/evidence/sealing';

// Compares a tenant's events in the database with its seals: the seal
// records in the database and the objects in the seal store. A seal pins
// every event up to its last_seq, so events deleted from the end, or
// changed and rehashed, no longer match. Events after the last seal are
// reported as unsealed, which is not a failure. See docs/adr/0009.
// The report types are Community's, in the sealing port, so verify can
// name them without ee/.

const KEY_SEQS = /(\d{12})-(\d{12})\.jsonl$/;

function lastSeqOfKey(key: string): number | null {
  const m = KEY_SEQS.exec(key);
  return m ? Number(m[2]) : null;
}

export async function checkSeals(args: {
  tenantId: string;
  events: EvidenceEvent[];
  seals: SealRecord[];
  status: SealStatus | null;
  store: SealStore;
  prefix: string;
}): Promise<SealReport> {
  const { tenantId, events, seals, store } = args;
  const findings: SealFinding[] = [];
  const bySeq = new Map(events.map((e) => [e.seq, e]));
  const lastDbSeq = events.at(-1)?.seq ?? 0;
  const report = (problem: SealProblem, seq: number | null, detail: string) =>
    findings.push({ problem, seq, detail });

  // 1. The records follow on from each other, from the first event.
  let expectedFirst = 1;
  let expectedPrev = GENESIS_HASH;
  for (const s of seals) {
    if (s.firstSeq !== expectedFirst || s.prevHash !== expectedPrev) {
      report(
        'seal_gap',
        expectedFirst,
        `seal ${s.objectKey} does not follow the seal before it`,
      );
    }
    expectedFirst = s.lastSeq + 1;
    expectedPrev = s.lastHash;
  }

  // 2. Each record's last hash still matches the event in the database.
  const mismatched: SealRecord[] = [];
  for (const s of seals) {
    const e = bySeq.get(s.lastSeq);
    if (!e) {
      if (s.lastSeq > lastDbSeq) {
        report(
          'sealed_events_missing',
          lastDbSeq + 1,
          `events ${lastDbSeq + 1} to ${s.lastSeq} are sealed but not in the database`,
        );
      }
      // A hole in the middle is already a chain break.
    } else if (e.hash !== s.lastHash) {
      mismatched.push(s);
    }
  }

  // 3. The store: every record has its object, every object has its
  // record, and the newest object matches the database event for event.
  const storeInfo: SealReport['store'] = {
    checked: false,
    objects: 0,
    newestKey: null,
    error: null,
  };
  let sealedThroughSeq = seals.at(-1)?.lastSeq ?? null;
  try {
    const versions = await store.list(tenantPrefix(args.prefix, tenantId));
    const byKey = new Map<string, string[]>();
    for (const v of versions)
      byKey.set(v.key, [...(byKey.get(v.key) ?? []), v.versionId]);
    storeInfo.objects = byKey.size;
    const recordByKey = new Map(seals.map((s) => [s.objectKey, s]));

    for (const s of seals) {
      const found = byKey.get(s.objectKey);
      if (!found) {
        report('seal_object_missing', s.firstSeq, `${s.objectKey} is not in the store`);
      } else if (!found.includes(s.versionId)) {
        report(
          'seal_object_missing',
          s.firstSeq,
          `${s.objectKey} has no version ${s.versionId} in the store`,
        );
      }
    }

    let newestKey: string | null = null;
    let newestSeq = -1;
    for (const [key, ids] of byKey) {
      const lastSeq = lastSeqOfKey(key);
      if (lastSeq === null) continue;
      if (lastSeq > newestSeq) {
        newestSeq = lastSeq;
        newestKey = key;
      }
      if (!recordByKey.has(key)) {
        report(
          'seal_record_missing',
          lastSeq,
          `${key} is in the store but has no record`,
        );
      }
      // A second version under one key is fine only with the same bytes.
      if (ids.length > 1) {
        const sums = new Set<string>();
        for (const id of ids) sums.add((await store.get(key, id)).checksumSha256);
        if (sums.size > 1) {
          report(
            'seal_object_mismatch',
            lastSeq,
            `${key} has versions with different content`,
          );
        }
      }
    }
    storeInfo.newestKey = newestKey;
    if (newestSeq > (sealedThroughSeq ?? 0)) sealedThroughSeq = newestSeq;

    // The objects to read: the newest, and any whose record no longer
    // matches the database, to find the first event that changed.
    const toRead = new Map<string, string>();
    if (newestKey) {
      toRead.set(
        newestKey,
        recordByKey.get(newestKey)?.versionId ?? byKey.get(newestKey)![0]!,
      );
    }
    for (const s of mismatched) {
      if (byKey.get(s.objectKey)?.includes(s.versionId))
        toRead.set(s.objectKey, s.versionId);
    }
    const explained = new Set<string>();
    for (const [key, versionId] of toRead) {
      const { body, checksumSha256 } = await store.get(key, versionId);
      const record = recordByKey.get(key);
      if (record && record.checksumSha256 !== checksumSha256) {
        report(
          'seal_object_mismatch',
          record.firstSeq,
          `${key} does not match its recorded checksum`,
        );
        continue;
      }
      let sealed: SealObject;
      try {
        sealed = parseSealObject(body);
      } catch (err) {
        report(
          'seal_object_mismatch',
          lastSeqOfKey(key),
          `${key}: ${(err as Error).message}`,
        );
        continue;
      }
      const own = chainProblem(
        sealed.events,
        sealed.header.first_seq,
        sealed.header.prev_hash,
      );
      if (own || sealed.header.tenant_id !== tenantId) {
        report(
          'seal_object_mismatch',
          sealed.header.first_seq,
          `${key} is not a sound seal: ${own ?? 'wrong tenant'}`,
        );
        continue;
      }
      if (record && record.lastHash !== sealed.header.last_hash) {
        report(
          'seal_object_mismatch',
          record.lastSeq,
          `${key} does not match its record`,
        );
      }
      const diff = compareWithDatabase(sealed, bySeq, lastDbSeq);
      if (diff) {
        findings.push(diff);
        explained.add(key);
      }
    }
    for (const s of mismatched) {
      if (!explained.has(s.objectKey)) {
        report(
          'sealed_event_changed',
          s.lastSeq,
          `event ${s.lastSeq} no longer matches seal ${s.objectKey}`,
        );
      }
    }
    storeInfo.checked = true;
  } catch (err) {
    storeInfo.error = (err as Error).message;
    report(
      'seal_store_unavailable',
      null,
      `the seal store could not be read: ${storeInfo.error}`,
    );
    for (const s of mismatched) {
      report(
        'sealed_event_changed',
        s.lastSeq,
        `event ${s.lastSeq} no longer matches seal ${s.objectKey}`,
      );
    }
  }

  findings.sort((a, b) => (a.seq ?? Infinity) - (b.seq ?? Infinity));
  const through = sealedThroughSeq ?? 0;
  return {
    enabled: true,
    count: seals.length,
    sealedThroughSeq,
    unsealed:
      lastDbSeq > through
        ? { fromSeq: through + 1, toSeq: lastDbSeq, count: lastDbSeq - through }
        : null,
    store: storeInfo,
    status: args.status,
    findings: dedupe(findings),
  };
}

// The first sealed event that the database no longer has, or has changed.
function compareWithDatabase(
  sealed: SealObject,
  bySeq: Map<number, EvidenceEvent>,
  lastDbSeq: number,
): SealFinding | null {
  for (const e of sealed.events) {
    const now = bySeq.get(e.seq);
    if (!now) {
      if (e.seq > lastDbSeq) {
        return {
          problem: 'sealed_events_missing',
          seq: e.seq,
          detail: `events ${e.seq} to ${sealed.header.last_seq} are sealed but not in the database`,
        };
      }
      continue;
    }
    // The whole event, signature included, not only the hash: an edit that
    // was not rehashed is also a chain break, but this says it was sealed.
    if (canonicalJson(now) !== canonicalJson(e)) {
      return {
        problem: 'sealed_event_changed',
        seq: e.seq,
        detail: `event ${e.seq} differs from the sealed copy`,
      };
    }
  }
  return null;
}

function dedupe(findings: SealFinding[]): SealFinding[] {
  const seen = new Set<string>();
  return findings.filter((f) => {
    const k = `${f.problem}:${f.seq}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
