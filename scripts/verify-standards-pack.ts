import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';

// Standalone checker for a Riskbound standards pack.
//
// Like verify-evidence.ts, it needs no Riskbound backend, no database and no
// npm packages, only Node 22.18 or later. Copy this one file and run:
//
//   node verify-standards-pack.ts --public-key riskbound-evidence.pem pack.json
//
// The public key must come from somewhere you trust, not from the pack. It
// is the same key that signs the evidence log.
//
// It checks that the pack was signed by one of the given keys and has not
// changed since: the signature covers the SHA-256 of the canonical JSON of
// the `pack` object (keys sorted at every level).
//
// To tie the pack to the evidence log, also pass the evidence export:
//
//   node verify-standards-pack.ts --public-key key.pem --evidence export.jsonl pack.json
//
// Then the pack's head event (evidenceLog.headSeq and headHash) must be in
// the export with the same hash. Check the export itself with
// verify-evidence.ts.
//
// What a valid signature means: this server produced this pack. It does not
// mean the mapping is right or that anyone certified anything. Read the
// pack's disclaimer and each item's "unsure" note.
//
// Exit code 0 means the pack checks out, 1 means it does not, 2 means the
// input could not be read. See docs/adr/0013 in the Riskbound repo.

const PACK_FORMAT = 'riskbound-standards-pack-v1';

type Algorithm = 'ed25519' | 'ecdsa-p256-sha256';

export type PackProblem =
  | 'bad_format'
  | 'unsigned'
  | 'digest_mismatch'
  | 'bad_signature'
  | 'unknown_key'
  | 'head_not_in_export'
  | 'tenant_mismatch';

export interface PackCheck {
  ok: boolean;
  problem: PackProblem | null;
  detail: string | null;
  framework: string | null;
  catalogVersion: string | null;
  tenantId: string | null;
  generatedAt: string | null;
  keyId: string | null;
  headSeq: number | null;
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

function verifies(algorithm: Algorithm, key: KeyObject, message: Buffer, sig: Buffer) {
  try {
    if (keyAlgorithm(key) !== algorithm) return false;
    return verify(algorithm === 'ed25519' ? null : 'sha256', message, key, sig);
  } catch {
    return false;
  }
}

interface Pack {
  format?: unknown;
  framework?: { id?: unknown; catalogVersion?: unknown };
  tenantId?: unknown;
  generatedAt?: unknown;
  evidenceLog?: { headSeq?: unknown; headHash?: unknown };
}

interface Signature {
  digestSha256?: unknown;
  algorithm?: unknown;
  keyId?: unknown;
  signature?: unknown;
}

// Checks a pack, given as the text of the file, against trusted keys. The
// evidence export, if given, is the text of the JSON lines file.
export function verifyPack(
  text: string,
  keys: KeyObject[],
  options: { evidence?: string } = {},
): PackCheck {
  const parsed = JSON.parse(text) as { pack?: Pack; signature?: Signature | null };
  const pack = parsed.pack;
  const result: PackCheck = {
    ok: false,
    problem: null,
    detail: null,
    framework: typeof pack?.framework?.id === 'string' ? pack.framework.id : null,
    catalogVersion:
      typeof pack?.framework?.catalogVersion === 'string'
        ? pack.framework.catalogVersion
        : null,
    tenantId: typeof pack?.tenantId === 'string' ? pack.tenantId : null,
    generatedAt: typeof pack?.generatedAt === 'string' ? pack.generatedAt : null,
    keyId: null,
    headSeq:
      typeof pack?.evidenceLog?.headSeq === 'number' ? pack.evidenceLog.headSeq : null,
    evidenceChecked: false,
  };
  const fail = (problem: PackProblem, detail: string): PackCheck => ({
    ...result,
    problem,
    detail,
  });

  if (!pack || pack.format !== PACK_FORMAT) {
    return fail('bad_format', `Not a ${PACK_FORMAT} file.`);
  }
  const sig = parsed.signature;
  if (!sig) {
    return fail(
      'unsigned',
      'The pack is not signed. The server that made it signs nothing.',
    );
  }
  result.keyId = typeof sig.keyId === 'string' ? sig.keyId : null;

  const digest = createHash('sha256').update(canonicalJson(pack), 'utf8').digest();
  if (digest.toString('hex') !== sig.digestSha256) {
    return fail('digest_mismatch', 'The pack has changed since it was signed.');
  }
  if (sig.algorithm !== 'ed25519' && sig.algorithm !== 'ecdsa-p256-sha256') {
    return fail('bad_signature', `Unknown algorithm ${String(sig.algorithm)}.`);
  }
  const algorithm: Algorithm = sig.algorithm;
  const candidates = keys.filter((k) => keyAlgorithm(k) === algorithm);
  if (candidates.length === 0) {
    return fail('unknown_key', `No ${algorithm} key was given.`);
  }
  const signature = Buffer.from(String(sig.signature), 'base64');
  if (!candidates.some((k) => verifies(algorithm, k, digest, signature))) {
    return fail('bad_signature', 'The signature does not verify with any key given.');
  }

  if (options.evidence !== undefined) {
    result.evidenceChecked = true;
    const headSeq = pack.evidenceLog?.headSeq;
    const headHash = pack.evidenceLog?.headHash;
    const lines = options.evidence
      .split('\n')
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    const header = lines.find((l) => l.kind === 'header');
    if (header && header.tenant_id !== pack.tenantId) {
      return fail('tenant_mismatch', 'The export is for another tenant.');
    }
    if (headSeq !== null && headSeq !== undefined) {
      const event = lines.find((l) => l.kind === 'event' && l.seq === headSeq);
      if (!event || event.hash !== headHash) {
        return fail(
          'head_not_in_export',
          `Event ${String(headSeq)} with the pack's head hash is not in the export.`,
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
      'Usage: node verify-standards-pack.ts --public-key <key.pem> [--public-key <old.pem>] [--evidence <export.jsonl>] [--json] <pack.json>',
    );
    return 2;
  }

  let result: PackCheck;
  try {
    result = verifyPack(readFileSync(files[0]!, 'utf8'), keyPaths.map(readPublicKey), {
      evidence: evidencePath ? readFileSync(evidencePath, 'utf8') : undefined,
    });
  } catch (err) {
    console.error(`Could not check ${files[0]}: ${(err as Error).message}`);
    return 2;
  }

  if (json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(
      `Framework: ${result.framework ?? '?'} (mapping ${result.catalogVersion ?? '?'})`,
    );
    console.log(`Tenant: ${result.tenantId ?? '?'}`);
    console.log(`Made: ${result.generatedAt ?? '?'}`);
    if (result.keyId) console.log(`Key id: ${result.keyId}`);
    console.log(
      result.ok
        ? result.evidenceChecked
          ? `Result: OK. Signed by a key given, unchanged, and its head event ${result.headSeq ?? '-'} is in the export.`
          : 'Result: OK. Signed by a key given and unchanged. No evidence export was given.'
        : `Result: FAILED (${result.problem}). ${result.detail}`,
    );
    console.log('A valid signature shows who made the pack. It is not a certification.');
  }
  return result.ok ? 0 : 1;
}

if (/verify-standards-pack\.(ts|js)$/.test(process.argv[1] ?? '')) {
  process.exitCode = main(process.argv.slice(2));
}
