import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';

// Standalone verifier for a Riskbound evidence export.
//
// It needs no Riskbound backend, no database and no npm packages: only
// Node 22.18 or later, which runs TypeScript files directly. Copy this one
// file and run:
//
//   node verify-evidence.ts --public-key riskbound-evidence.pem export.jsonl
//
// The public key must come from somewhere you trust, not from the export.
// For a KMS key: aws kms get-public-key --key-id <id> --query PublicKey
// --output text | base64 -d > key.der, then pass key.der (DER works too).
//
// After a key rotation the log holds events signed by more than one key.
// Pass every key, old and new, with one --public-key each:
//
//   node verify-evidence.ts --public-key old.pem --public-key new.pem export.jsonl
//
// The export header lists the key ids it needs (key_ids) and the server's
// copy of each public key (keys), for comparison only.
//
// It checks that the hash chain is intact from the first event to the
// last, and that every signature verifies with one of the given keys.
// Exit code 0 means the export checks out, 1 means it does not, 2 means
// the input could not be read. See docs/adr/0007 in the Riskbound repo.
//
// Each key is only accepted for events dated inside the period it was in
// use, as the export header states it (first_used_at to retired_at, plus a
// grace period). An event dated well before an earlier one also fails.
//
// Seals: Riskbound writes each tenant's events, in batches, to an S3 bucket
// with Object Lock, where nobody can change or delete them. The header
// lists the seals. Download the seal objects from the bucket yourself and
// pass each with --seal:
//
//   node verify-evidence.ts --public-key key.pem --seal a.jsonl --seal b.jsonl export.jsonl
//
// Every event in a seal object must be in the export, unchanged. That is
// what catches events deleted from the end of the log. Events after the
// last seal are reported as unsealed, which is not a failure.
//
// What it cannot tell: whether events after the last seal were left out.
// Compare event_count and the last hash with an earlier export.

const FORMAT = 'riskbound-evidence-v1';
const SEAL_FORMAT = 'riskbound-evidence-seal-v1';
const GENESIS_HASH = '0'.repeat(64);
const DEFAULT_GRACE_SECONDS = 900;

type Algorithm = 'ed25519' | 'ecdsa-p256-sha256';

interface ExportEvent {
  kind: 'event';
  tenant_id: string;
  seq: number;
  type: string;
  decision_id: string | null;
  payload: unknown;
  prev_hash: string;
  hash: string;
  created_at: string;
  signature: string | null;
  key_id: string | null;
  signature_alg: Algorithm | null;
}

interface HeaderKey {
  key_id: string;
  algorithm: string;
  public_key_pem: string;
  first_used_at?: string | null;
  retired_at?: string | null;
}

interface HeaderSeal {
  object_key: string;
  first_seq: number;
  last_seq: number;
  prev_hash: string;
  last_hash: string;
  checksum_sha256: string;
}

interface ExportHeader {
  kind: 'header';
  format: string;
  tenant_id: string;
  event_count: number;
  keys?: HeaderKey[];
  key_window_grace_seconds?: number;
  seals?: HeaderSeal[];
}

interface SealHeader {
  kind: 'seal';
  format: string;
  tenant_id: string;
  first_seq: number;
  last_seq: number;
  event_count: number;
  prev_hash: string;
  last_hash: string;
}

export type Problem =
  | 'chain'
  | 'bad_signature'
  | 'unsigned_after_signed'
  | 'unsigned'
  | 'wrong_tenant'
  | 'count_mismatch'
  | 'key_outside_window'
  | 'time_out_of_order'
  | 'seal_gap'
  | 'sealed_events_missing'
  | 'sealed_event_changed'
  | 'seal_object_mismatch';

export interface VerifyResult {
  ok: boolean;
  tenantId: string;
  checked: number;
  brokenAtSeq: number | null;
  problem: Problem | null;
  signed: number;
  unsigned: number;
  invalid: number;
  legacyUnsignedThroughSeq: number | null;
  keyIds: string[];
  // The last event covered by a seal, and the events after it.
  sealedThroughSeq: number | null;
  unsealed: { fromSeq: number; toSeq: number; count: number } | null;
  sealFilesChecked: number;
  notes: string[];
}

// JSON with object keys sorted at every level. Must match how Riskbound
// hashes, which is sorted keys, no spaces, undefined fields left out.
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort()) {
      if (obj[key] !== undefined) out[key] = sortKeys(obj[key]);
    }
    return out;
  }
  return value;
}

function eventHash(e: ExportEvent, prevHash: string): string {
  const text = canonicalJson({
    tenant_id: e.tenant_id,
    seq: e.seq,
    type: e.type,
    decision_id: e.decision_id,
    payload: e.payload,
    prev_hash: prevHash,
    created_at: e.created_at,
  });
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function keyAlgorithm(key: KeyObject): Algorithm | null {
  if (key.asymmetricKeyType === 'ed25519') return 'ed25519';
  if (
    key.asymmetricKeyType === 'ec' &&
    key.asymmetricKeyDetails?.namedCurve === 'prime256v1'
  ) {
    return 'ecdsa-p256-sha256';
  }
  return null;
}

// Each signature is over the 32 bytes of the event's hash. Returns the key
// that verifies it, or null.
function signingKey(e: ExportEvent, keys: KeyObject[]): KeyObject | null {
  const message = Buffer.from(e.hash, 'hex');
  const signature = Buffer.from(e.signature ?? '', 'base64');
  for (const key of keys) {
    if (keyAlgorithm(key) !== e.signature_alg) continue;
    try {
      const digest = e.signature_alg === 'ed25519' ? null : 'sha256';
      if (verify(digest, message, key, signature)) return key;
    } catch {
      // A malformed signature is just not valid.
    }
  }
  return null;
}

function pemOf(key: KeyObject): string {
  return key.export({ type: 'spki', format: 'pem' }).toString();
}

// The period each given key was in use, from the header, matched by public
// key. A key the header does not describe has no limit.
function windowsFor(
  keys: KeyObject[],
  header: ExportHeader,
  graceMs: number,
): Map<KeyObject, { from: number; until: number }> {
  const byPem = new Map((header.keys ?? []).map((k) => [k.public_key_pem, k]));
  const out = new Map<KeyObject, { from: number; until: number }>();
  for (const key of keys) {
    const k = byPem.get(pemOf(key));
    out.set(key, {
      from: k?.first_used_at ? Date.parse(k.first_used_at) - graceMs : -Infinity,
      until: k?.retired_at ? Date.parse(k.retired_at) + graceMs : Infinity,
    });
  }
  return out;
}

export function parseSeal(text: string): { header: SealHeader; events: ExportEvent[] } {
  const lines = text.split('\n').filter((l) => l.trim() !== '');
  const header = JSON.parse(lines[0] ?? '{}') as SealHeader;
  if (header.kind !== 'seal' || header.format !== SEAL_FORMAT) {
    throw new Error(`The first line is not a ${SEAL_FORMAT} header`);
  }
  const events = lines.slice(1).map((line) => JSON.parse(line) as ExportEvent);
  return { header, events };
}

// The same event, field for field, signature included.
function sameEvent(a: ExportEvent, b: ExportEvent): boolean {
  const strip = ({ kind: _k, ...rest }: ExportEvent) => rest;
  return canonicalJson(strip(a)) === canonicalJson(strip(b));
}

export function parseExport(text: string): {
  header: ExportHeader;
  events: ExportEvent[];
} {
  const lines = text.split('\n').filter((l) => l.trim() !== '');
  if (lines.length === 0) throw new Error('The export is empty');
  const header = JSON.parse(lines[0]!) as ExportHeader;
  if (header.kind !== 'header' || header.format !== FORMAT) {
    throw new Error(`The first line is not a ${FORMAT} header`);
  }
  const events = lines.slice(1).map((line, i) => {
    const e = JSON.parse(line) as ExportEvent;
    if (e.kind !== 'event') throw new Error(`Line ${i + 2} is not an event`);
    return e;
  });
  return { header, events };
}

export function verifyExport(
  text: string,
  publicKeys: KeyObject[],
  options: { requireSigned?: boolean; seals?: string[] } = {},
): VerifyResult {
  const { header, events } = parseExport(text);
  const result: VerifyResult = {
    ok: true,
    tenantId: header.tenant_id,
    checked: events.length,
    brokenAtSeq: null,
    problem: null,
    signed: 0,
    unsigned: 0,
    invalid: 0,
    legacyUnsignedThroughSeq: null,
    keyIds: [],
    sealedThroughSeq: null,
    unsealed: null,
    sealFilesChecked: 0,
    notes: [],
  };
  const fail = (seq: number | null, problem: Problem) => {
    if (result.ok) {
      result.ok = false;
      result.brokenAtSeq = seq;
      result.problem = problem;
    }
  };

  if (header.event_count !== events.length) {
    result.notes.push(
      `The header says ${header.event_count} events, the file has ${events.length}`,
    );
    fail(null, 'count_mismatch');
  }

  const graceMs = (header.key_window_grace_seconds ?? DEFAULT_GRACE_SECONDS) * 1000;
  const windows = windowsFor(publicKeys, header, graceMs);
  const keyIds = new Set<string>();
  let prevHash = GENESIS_HASH;
  let chainBroken = false;
  let latestTime = -Infinity;
  events.forEach((e, i) => {
    if (e.tenant_id !== header.tenant_id) fail(e.seq, 'wrong_tenant');

    const time = Date.parse(e.created_at);
    if (time < latestTime - graceMs) fail(e.seq, 'time_out_of_order');
    latestTime = Math.max(latestTime, time);

    if (!chainBroken) {
      if (
        e.seq !== i + 1 ||
        e.prev_hash !== prevHash ||
        e.hash !== eventHash(e, prevHash)
      ) {
        chainBroken = true;
        fail(e.seq, 'chain');
      }
    }
    prevHash = e.hash;

    if (!e.signature) {
      result.unsigned += 1;
      if (result.signed === 0) {
        result.legacyUnsignedThroughSeq = e.seq;
        if (options.requireSigned) fail(e.seq, 'unsigned');
      } else {
        fail(e.seq, 'unsigned_after_signed');
      }
      return;
    }
    result.signed += 1;
    if (e.key_id) keyIds.add(e.key_id);
    const key = signingKey(e, publicKeys);
    if (!key) {
      result.invalid += 1;
      fail(e.seq, 'bad_signature');
      return;
    }
    const window = windows.get(key)!;
    if (time < window.from || time > window.until) {
      result.invalid += 1;
      fail(e.seq, 'key_outside_window');
    }
  });
  result.keyIds = [...keyIds].sort();

  checkSeals(header, events, options.seals ?? [], result, fail);

  // Informational only: the keys in the export are never trusted.
  const given = new Set(publicKeys.map((k) => k.export({ type: 'spki', format: 'pem' })));
  for (const k of header.keys ?? []) {
    if (!given.has(k.public_key_pem)) {
      result.notes.push(`The export names key ${k.key_id}, which is not one you gave`);
    }
  }
  return result;
}

// Compares the export with its seals: the list in the header, and the
// seal objects the auditor downloaded from the bucket. Only the objects are
// beyond our reach; the header is ours, like the rest of the export.
function checkSeals(
  header: ExportHeader,
  events: ExportEvent[],
  sealTexts: string[],
  result: VerifyResult,
  report: (seq: number | null, problem: Problem) => void,
): void {
  // Collected, then reported from the lowest event up, so the first
  // problem named is the first event that differs.
  const found: { seq: number; problem: Problem }[] = [];
  const fail = (seq: number, problem: Problem) => found.push({ seq, problem });
  const bySeq = new Map(events.map((e) => [e.seq, e]));
  const lastSeq = events.at(-1)?.seq ?? 0;
  let through = 0;

  // The header's seals follow on from each other and match the events.
  let expectedFirst = 1;
  let expectedPrev = GENESIS_HASH;
  for (const s of header.seals ?? []) {
    if (s.first_seq !== expectedFirst || s.prev_hash !== expectedPrev) {
      fail(expectedFirst, 'seal_gap');
    }
    expectedFirst = s.last_seq + 1;
    expectedPrev = s.last_hash;
    through = Math.max(through, s.last_seq);
    const e = bySeq.get(s.last_seq);
    if (!e) {
      if (s.last_seq > lastSeq) fail(lastSeq + 1, 'sealed_events_missing');
    } else if (e.hash !== s.last_hash) {
      fail(s.last_seq, 'sealed_event_changed');
    }
  }

  // Each seal object, event for event.
  for (const text of sealTexts) {
    const sealed = parseSeal(text);
    result.sealFilesChecked += 1;
    const sum = createHash('sha256').update(text, 'utf8').digest('base64');
    result.notes.push(
      `Seal ${sealed.header.first_seq} to ${sealed.header.last_seq}: SHA-256 ${sum}. Compare with ChecksumSHA256 in the bucket`,
    );
    if (sealed.header.tenant_id !== header.tenant_id) {
      fail(sealed.header.first_seq, 'wrong_tenant');
      continue;
    }
    const listed = (header.seals ?? []).find(
      (s) =>
        s.first_seq === sealed.header.first_seq && s.last_seq === sealed.header.last_seq,
    );
    if (
      listed &&
      (listed.checksum_sha256 !== sum || listed.last_hash !== sealed.header.last_hash)
    ) {
      fail(sealed.header.first_seq, 'seal_object_mismatch');
    }
    if (!listed) {
      result.notes.push(
        `The export does not list the seal for events ${sealed.header.first_seq} to ${sealed.header.last_seq}`,
      );
    }
    // The object's own chain must add up before it can vouch for anything.
    let prev = sealed.header.prev_hash;
    let expected = sealed.header.first_seq;
    for (const e of sealed.events) {
      if (e.seq !== expected || e.prev_hash !== prev || e.hash !== eventHash(e, prev)) {
        fail(e.seq, 'seal_object_mismatch');
        break;
      }
      prev = e.hash;
      expected += 1;
    }
    if (prev !== sealed.header.last_hash)
      fail(sealed.header.last_seq, 'seal_object_mismatch');
    through = Math.max(through, sealed.header.last_seq);
    for (const e of sealed.events) {
      const mine = bySeq.get(e.seq);
      if (!mine) {
        if (e.seq > lastSeq) {
          fail(e.seq, 'sealed_events_missing');
          break;
        }
        continue;
      }
      if (!sameEvent(mine, e)) {
        fail(e.seq, 'sealed_event_changed');
        break;
      }
    }
  }

  found.sort((a, b) => a.seq - b.seq);
  for (const f of found) report(f.seq, f.problem);

  result.sealedThroughSeq = through > 0 ? through : null;
  if (lastSeq > through) {
    result.unsealed = { fromSeq: through + 1, toSeq: lastSeq, count: lastSeq - through };
  }
}

export function readPublicKey(path: string): KeyObject {
  const bytes = readFileSync(path);
  const text = bytes.toString('utf8');
  const key = text.includes('-----BEGIN')
    ? createPublicKey(text)
    : createPublicKey({ key: bytes, format: 'der', type: 'spki' });
  if (!keyAlgorithm(key)) {
    throw new Error(`${path} is not an Ed25519 or P-256 public key`);
  }
  return key;
}

function main(argv: string[]): number {
  const keyPaths: string[] = [];
  const sealPaths: string[] = [];
  const files: string[] = [];
  let requireSigned = false;
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--public-key') keyPaths.push(argv[++i] ?? '');
    else if (arg === '--seal') sealPaths.push(argv[++i] ?? '');
    else if (arg === '--require-signed') requireSigned = true;
    else if (arg === '--json') json = true;
    else files.push(arg);
  }
  if (
    files.length !== 1 ||
    keyPaths.length === 0 ||
    keyPaths.includes('') ||
    sealPaths.includes('')
  ) {
    console.error(
      'Usage: node verify-evidence.ts --public-key <key.pem> [--public-key <old.pem>] [--seal <seal.jsonl>]... [--require-signed] [--json] <export.jsonl>',
    );
    return 2;
  }

  let result: VerifyResult;
  try {
    const keys = keyPaths.map(readPublicKey);
    const seals = sealPaths.map((p) => readFileSync(p, 'utf8'));
    result = verifyExport(readFileSync(files[0]!, 'utf8'), keys, {
      requireSigned,
      seals,
    });
  } catch (err) {
    console.error(`Could not check ${files[0]}: ${(err as Error).message}`);
    return 2;
  }

  if (json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`Tenant: ${result.tenantId}`);
    console.log(`Events checked: ${result.checked}`);
    console.log(
      `Signed: ${result.signed}, unsigned: ${result.unsigned}, invalid signatures: ${result.invalid}`,
    );
    if (result.legacyUnsignedThroughSeq !== null) {
      console.log(
        `Events 1 to ${result.legacyUnsignedThroughSeq} are unsigned: written before signing was on.`,
      );
    }
    if (result.keyIds.length) console.log(`Key ids: ${result.keyIds.join(', ')}`);
    console.log(
      result.sealedThroughSeq === null
        ? 'Sealed: nothing'
        : `Sealed: events 1 to ${result.sealedThroughSeq} (${result.sealFilesChecked} seal files checked)`,
    );
    if (result.unsealed) {
      console.log(
        `Unsealed: events ${result.unsealed.fromSeq} to ${result.unsealed.toSeq}, not sealed yet. Not a failure.`,
      );
    }
    for (const note of result.notes) console.log(`Note: ${note}`);
    console.log(
      result.ok
        ? result.sealFilesChecked > 0
          ? 'Result: OK. The chain is intact, every signature verifies and every seal matches.'
          : 'Result: OK. The chain is intact and every signature verifies. No seal files were given.'
        : `Result: FAILED at event ${result.brokenAtSeq ?? '-'} (${result.problem}).`,
    );
  }
  return result.ok ? 0 : 1;
}

if (/verify-evidence\.(ts|js)$/.test(process.argv[1] ?? '')) {
  process.exitCode = main(process.argv.slice(2));
}
