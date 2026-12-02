// Issues an Enterprise licence (docs/adr/0020). Needs the vendor's private
// signing key, which is never in this repository.
//
//   npx ts-node ee/scripts/issue-licence.ts --to "Acme Bank" --days 365 \
//     --key path/to/licence-signing-key.pem > acme.licence
//
// Prints only the licence, so it can go straight to a file. The customer
// sets it as RISKBOUND_LICENSE. It checks the result against the public keys
// in src/edition/licence.ts before printing, so a licence that would not
// work is never handed out.
import { createPrivateKey, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  checkLicence,
  LICENCE_PREFIX,
  type LicencePayload,
} from '../../src/edition/licence';

const ALL_FEATURES = ['sso', 'kms_signing', 'evidence_sealing', 'insure'];

export function signLicence(payload: LicencePayload, privateKeyPem: string): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = sign(
    null,
    Buffer.from(`${LICENCE_PREFIX}.${body}`, 'ascii'),
    createPrivateKey(privateKeyPem),
  ).toString('base64url');
  return `${LICENCE_PREFIX}.${body}.${signature}`;
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function main() {
  const to = arg('to');
  const keyFile = arg('key') ?? process.env.RISKBOUND_LICENCE_SIGNING_KEY_FILE;
  const days = Number(arg('days') ?? 365);
  const kid = arg('kid') ?? 'rbl-2026-1';
  const features = (arg('features') ?? ALL_FEATURES.join(',')).split(',').filter(Boolean);
  if (!to || !keyFile || !Number.isFinite(days) || days <= 0) {
    console.error(
      'Usage: issue-licence --to "<customer>" --key <private key pem> [--days 365] [--kid rbl-2026-1] [--features sso,insure]',
    );
    process.exit(2);
  }
  const now = new Date();
  const payload: LicencePayload = {
    v: 1,
    kid,
    sub: to,
    edition: 'enterprise',
    features,
    iat: now.toISOString(),
    exp: new Date(now.getTime() + days * 86_400_000).toISOString(),
  };
  const licence = signLicence(payload, readFileSync(keyFile, 'utf8'));
  const check = checkLicence(licence, now);
  if (!check.ok) {
    console.error(`The new licence does not verify: ${check.reason}. Nothing printed.`);
    process.exit(1);
  }
  console.error(`Licence for ${to}, ${features.join(', ')}, valid until ${payload.exp}.`);
  process.stdout.write(`${licence}\n`);
}

if (require.main === module) main();
