import type { Env } from '../../config/env';
import { enterpriseConfigError } from '../../edition/edition';
import { LocalEd25519Signer, type EventSigner } from './signer';

// The port for the KMS signer, an Enterprise feature in ee/ (docs/adr/0007,
// docs/adr/0018). Null in Community.
export const KMS_SIGNER = Symbol('KMS_SIGNER');

// Makes a signer from a KMS key id. It should read the key once, so a wrong
// key id or a missing permission stops the process at boot.
export type KmsSignerFactory = (env: Env) => Promise<EventSigner>;

// Picks the evidence signer from config. The local key is the Community
// signer. "kms" needs Enterprise: without it the server refuses to start,
// rather than sign with something else than it was told to.
export async function createSigner(
  env: Env,
  kms: KmsSignerFactory | null = null,
): Promise<EventSigner | null> {
  if (env.EVIDENCE_SIGNER === 'local') {
    return new LocalEd25519Signer(env.EVIDENCE_SIGNING_KEY!);
  }
  if (env.EVIDENCE_SIGNER === 'kms') {
    if (!kms) throw enterpriseConfigError('kms_signing', 'EVIDENCE_SIGNER=kms');
    return kms(env);
  }
  console.warn('evidence events are not signed (EVIDENCE_SIGNER=none)');
  return null;
}
