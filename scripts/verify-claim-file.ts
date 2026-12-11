import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';

// Standalone checker for a Riskbound claim file.
//
// Like verify-evidence.ts, it needs no Riskbound backend, no database and no
// npm packages, only Node 22.18 or later. Copy this one file and run:
//
//   node verify-claim-file.ts --public-key riskbound-evidence.pem claim.json
//
// The public key must come from somewhere you trust, not from the file. It
// is the same key that signs the evidence log.
//
// It checks two things. First, that the file was signed by one of the given
// keys and has not changed since: the signature covers the SHA-256 of the
// canonical JSON of the `pack` object (keys sorted at every level). Second,
// that every event inside is as it was signed: its hash is worked out again
// from its fields, and its own signature is checked over that hash.
//
// To tie the events to the evidence log, also pass the evidence export:
//
//   node verify-claim-file.ts --public-key key.pem --evidence export.jsonl claim.json
//
// Then every event in the file must be in the export with the same hash.
// Check the export itself with verify-evidence.ts. Without the export, the
// file cannot show that no other event about the action exists.
//
// What a valid file means: this server made this file, and these events are
// what it recorded. It does not mean the loss is real: the loss is what the
// organisation recorded itself. It does not mean the claim should be paid.
//
// Exit code 0 means the file checks out, 1 means it does not, 2 means the
// input could not be read. See docs/adr/0044 in the Riskbound repo.

const FILE_FORMAT = 'riskbound-claim-file';

type Algorithm = 'ed25519' | 'ecdsa-p256-sha256';

export type ClaimFileProblem =
  | 'bad_format'
  | 'unsigned'
  | 'digest_mismatch'
  | 'bad_signature'
  | 'unknown_key'
  | 'event_changed'
  | 'event_unsigned'
  | 'event_bad_signature'
  | 'event_not_in_export'
  | 'tenant_mismatch';

export interface ClaimFileCheck {
  ok: boolean;
  problem: ClaimFileProblem | null;
  detail: string | null;
  tenantId: string | null;
  generatedAt: string | null;
  keyId: string | null;
  claimId: string | null;
  status: string | null;
  claimedMinor: number | null;
  currency: string | null;
  // Whether the file says the record supports the claim under the terms.
  supported: boolean | null;
  failedChecks: string[];
  // Whether the whole record checked when the file was made.
  recordOk: boolean | null;
  events: number;
  evidenceChecked: boolean;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return Object.keys(obj)
      .sort()
      .reduce<Record<string, unknown>>((acc, key) => {
        if (obj[key] !== undefined) acc[key] = sortKeys(obj[key]);
        return acc;
      }, {});
  }
  return value;
}

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest();

function keyAlgorithm(key: KeyObject): Algorithm | null {
  if (key.asymmetricKeyType === 'ed25519') return 'ed25519';
  if (
    key.asymmetricKeyType === 'ec' &&
    key.asymmetricKeyDetails?.namedCurve === 'prime256v1'
  ) {
    return 'ecdsa-p256-sha256';
  }
  return null;
}

function verifies(algorithm: unknown, keys: KeyObject[], message: Buffer, sig: Buffer) {
  if (algorithm !== 'ed25519' && algorithm !== 'ecdsa-p256-sha256') return false;
  return keys.some((key) => {
    try {
      if (keyAlgorithm(key) !== algorithm) return false;
      return verify(algorithm === 'ed25519' ? null : 'sha256', message, key, sig);
    } catch {
      return false;
    }
  });
}

interface FileEvent {
  tenant_id?: unknown;
  seq?: unknown;
  type?: unknown;
  decision_id?: unknown;
  payload?: unknown;
  prev_hash?: unknown;
  hash?: unknown;
  created_at?: unknown;
  signature?: unknown;
  signature_alg?: unknown;
}

interface File {
  format?: unknown;
  tenant_id?: unknown;
  generated_at?: unknown;
  supported?: unknown;
  checks?: { check?: unknown; passed?: unknown }[];
  claim?: { id?: unknown; status?: unknown; claimed_minor?: unknown; currency?: unknown };
  record?: { ok?: unknown };
  events?: FileEvent[];
}

interface Signature {
  digest_sha256?: unknown;
  algorithm?: unknown;
  key_id?: unknown;
  value?: unknown;
}

// Checks a claim file, given as the text of the file, against trusted keys.
// The evidence export, if given, is the text of the JSON lines file.
export function verifyClaimFile(
  text: string,
  keys: KeyObject[],
  options: { evidence?: string } = {},
): ClaimFileCheck {
  const parsed = JSON.parse(text) as { pack?: File; signature?: Signature | null };
  const file = parsed.pack;
  const str = (v: unknown) => (typeof v === 'string' ? v : null);
  const result: ClaimFileCheck = {
    ok: false,
    problem: null,
    detail: null,
    tenantId: str(file?.tenant_id),
    generatedAt: str(file?.generated_at),
    keyId: null,
    claimId: str(file?.claim?.id),
    status: str(file?.claim?.status),
    claimedMinor:
      typeof file?.claim?.claimed_minor === 'number' ? file.claim.claimed_minor : null,
    currency: str(file?.claim?.currency),
    supported: typeof file?.supported === 'boolean' ? file.supported : null,
    failedChecks: (file?.checks ?? [])
      .filter((c) => c.passed !== true)
      .map((c) => String(c.check)),
    recordOk: typeof file?.record?.ok === 'boolean' ? file.record.ok : null,
    events: file?.events?.length ?? 0,
    evidenceChecked: false,
  };
  const fail = (problem: ClaimFileProblem, detail: string): ClaimFileCheck => ({
    ...result,
    problem,
    detail,
  });

  if (!file || file.format !== FILE_FORMAT) {
    return fail('bad_format', `Not a ${FILE_FORMAT} file.`);
  }
  const sig = parsed.signature;
  if (!sig) {
    return fail(
      'unsigned',
      'The file is not signed. The server that made it signs nothing.',
    );
  }
  result.keyId = str(sig.key_id);

  const digest = sha256(canonicalJson(file));
  if (digest.toString('hex') !== sig.digest_sha256) {
    return fail('digest_mismatch', 'The file has changed since it was signed.');
  }
  if (!keys.some((k) => keyAlgorithm(k) === sig.algorithm)) {
    return fail('unknown_key', `No ${String(sig.algorithm)} key was given.`);
  }
  if (!verifies(sig.algorithm, keys, digest, Buffer.from(String(sig.value), 'base64'))) {
    return fail('bad_signature', 'The signature does not verify with any key given.');
  }

  // Each event, as it was signed when it was written.
  for (const e of file.events ?? []) {
    const hash = sha256(
      canonicalJson({
        tenant_id: e.tenant_id,
        seq: e.seq,
        type: e.type,
        decision_id: e.decision_id,
        payload: e.payload,
        prev_hash: e.prev_hash,
        created_at: e.created_at,
      }),
    );
    if (hash.toString('hex') !== e.hash) {
      return fail('event_changed', `Event ${String(e.seq)} does not match its hash.`);
    }
    if (typeof e.signature !== 'string') {
      return fail('event_unsigned', `Event ${String(e.seq)} carries no signature.`);
    }
    if (!verifies(e.signature_alg, keys, hash, Buffer.from(e.signature, 'base64'))) {
      return fail(
        'event_bad_signature',
        `The signature of event ${String(e.seq)} does not verify with any key given.`,
      );
    }
  }

  if (options.evidence !== undefined) {
    result.evidenceChecked = true;
    const lines = options.evidence
      .split('\n')
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    const header = lines.find((l) => l.kind === 'header');
    if (header && header.tenant_id !== file.tenant_id) {
      return fail('tenant_mismatch', 'The export is for another tenant.');
    }
    const bySeq = new Map(
      lines.filter((l) => l.kind === 'event').map((l) => [l.seq, l.hash] as const),
    );
    for (const e of file.events ?? []) {
      if (bySeq.get(e.seq) !== e.hash) {
        return fail(
          'event_not_in_export',
          `Event ${String(e.seq)} is not in the export with the same hash.`,
        );
      }
    }
  }
  return { ...result, ok: true };
}

function readPublicKey(path: string): KeyObject {
  const bytes = readFileSync(path);
  const text = bytes.toString('utf8');
  if (text.includes('-----BEGIN')) return createPublicKey(text);
  return createPublicKey({ key: bytes, format: 'der', type: 'spki' });
}

function main(argv: string[]): number {
  const keyPaths: string[] = [];
  const files: string[] = [];
  let evidencePath: string | null = null;
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--public-key') keyPaths.push(argv[++i] ?? '');
    else if (arg === '--evidence') evidencePath = argv[++i] ?? '';
    else if (arg === '--json') json = true;
    else files.push(arg);
  }
  if (
    files.length !== 1 ||
    keyPaths.length === 0 ||
    keyPaths.includes('') ||
    evidencePath === ''
  ) {
    console.error(
      'Usage: node verify-claim-file.ts --public-key <key.pem> [--public-key <old.pem>] [--evidence <export.jsonl>] [--json] <claim.json>',
    );
    return 2;
  }

  let result: ClaimFileCheck;
  try {
    result = verifyClaimFile(
      readFileSync(files[0]!, 'utf8'),
      keyPaths.map(readPublicKey),
      { evidence: evidencePath ? readFileSync(evidencePath, 'utf8') : undefined },
    );
  } catch (err) {
    console.error(`Could not check ${files[0]}: ${(err as Error).message}`);
    return 2;
  }

  if (json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`Claim: ${result.claimId ?? '?'} (${result.status ?? '?'})`);
    console.log(`Tenant: ${result.tenantId ?? '?'}`);
    console.log(`Made: ${result.generatedAt ?? '?'}`);
    if (result.keyId) console.log(`Key id: ${result.keyId}`);
    if (result.ok) {
      console.log(
        result.evidenceChecked
          ? `Result: OK. Signed by a key given, unchanged, and its ${result.events} events are in the export.`
          : `Result: OK. Signed by a key given and unchanged, with ${result.events} signed events. No evidence export was given.`,
      );
      console.log(
        result.supported
          ? 'The file says the record supports the claim under the terms.'
          : `The file says the record does not support the claim: ${result.failedChecks.join(', ') || 'no reason given'}.`,
      );
      if (result.recordOk === false) {
        console.log('The file says the whole record did NOT check when it was made.');
      }
    } else {
      console.log(`Result: FAILED (${result.problem}). ${result.detail}`);
    }
    console.log(
      'A valid file shows what was recorded. The loss is what the organisation said it was, and whether to pay is for the provider.',
    );
  }
  return result.ok ? 0 : 1;
}

if (/verify-claim-file\.(ts|js)$/.test(process.argv[1] ?? '')) {
  process.exitCode = main(process.argv.slice(2));
}
