import { KMSClient } from '@aws-sdk/client-kms';
import type { Env } from '../../../src/config/env';
import type { EventSigner } from '../../../src/modules/evidence/signer';
import { KmsSigner } from './kms-signer';

// Fills Community's KMS_SIGNER port (src/modules/evidence/create-signer.ts)
// for EVIDENCE_SIGNER=kms. The key is read once here, so a wrong key id or a
// missing permission stops the process at boot, not at the first decision.
export async function createKmsSigner(env: Env): Promise<EventSigner> {
  const signer = new KmsSigner(
    new KMSClient(env.AWS_REGION ? { region: env.AWS_REGION } : {}),
    env.EVIDENCE_KMS_KEY_ID!,
  );
  const key = await signer.publicKey();
  console.warn(`evidence signing with KMS key ${key.keyId} (${key.algorithm})`);
  return signer;
}
