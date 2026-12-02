import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
// The same verifier as scripts/verify-evidence.ts in the repository, built
// into the CLI so it needs nothing else installed.
import { readPublicKey, verifyExport, type VerifyResult } from '../../../scripts/verify-evidence.ts';
import { CliError, type Context } from '../context.ts';
import { layoutOf } from '../install.ts';

// Checks an evidence export offline: the hash chain, every signature, and
// any seal files given. Returns true when it checks out.
export function verify(
  ctx: Context,
  opts: {
    dir: string;
    file: string;
    publicKeys: string[];
    seals: string[];
    requireSigned?: boolean;
    json?: boolean;
  },
): boolean {
  let keyPaths = opts.publicKeys.map((p) => resolve(ctx.cwd, p));
  if (keyPaths.length === 0) {
    // The key `riskbound init` made. It came from this machine, not from the
    // export, so it can be trusted for an export of this install.
    const own = layoutOf(opts.dir).publicKey;
    if (!existsSync(own)) {
      throw new CliError(
        'Give the public key to check with: --public-key <key.pem>. It must come from somewhere you trust, not from the export.',
        2,
      );
    }
    keyPaths = [own];
    if (!opts.json) ctx.io.out(`Using the public key of this install: ${own}`);
  }

  const file = resolve(ctx.cwd, opts.file);
  let result: VerifyResult;
  try {
    const keys = keyPaths.map(readPublicKey);
    const seals = opts.seals.map((p) => readFileSync(resolve(ctx.cwd, p), 'utf8'));
    result = verifyExport(readFileSync(file, 'utf8'), keys, {
      requireSigned: opts.requireSigned ?? false,
      seals,
    });
  } catch (err) {
    throw new CliError(`Could not check ${opts.file}: ${(err as Error).message}`, 2);
  }

  if (opts.json) {
    ctx.io.out(JSON.stringify(result, null, 2));
    return result.ok;
  }
  ctx.io.out(`Tenant: ${result.tenantId}`);
  ctx.io.out(`Events checked: ${result.checked}`);
  ctx.io.out(`Signed: ${result.signed}, unsigned: ${result.unsigned}, invalid signatures: ${result.invalid}`);
  if (result.keyIds.length) ctx.io.out(`Key ids: ${result.keyIds.join(', ')}`);
  ctx.io.out(
    result.sealedThroughSeq === null
      ? 'Sealed: nothing'
      : `Sealed: events 1 to ${result.sealedThroughSeq} (${result.sealFilesChecked} seal files checked)`,
  );
  if (result.unsealed) {
    ctx.io.out(`Unsealed: events ${result.unsealed.fromSeq} to ${result.unsealed.toSeq}. Not a failure.`);
  }
  for (const note of result.notes) ctx.io.out(`Note: ${note}`);
  ctx.io.out(
    result.ok
      ? 'Result: OK. The chain is intact and every signature verifies.'
      : `Result: FAILED at event ${result.brokenAtSeq ?? '-'} (${result.problem}).`,
  );
  return result.ok;
}
