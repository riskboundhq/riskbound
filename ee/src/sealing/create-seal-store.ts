import { S3Client } from '@aws-sdk/client-s3';
import path from 'node:path';
import type { Env } from '../../../src/config/env';
import { S3SealStore } from './s3-seal-store';
import { LocalDirectorySealStore, type SealStore } from './seal-store';

// Picks the seal store from config. Sealing is optional: with "none",
// nothing is sealed and verify reports every event as unsealed. See
// docs/adr/0009.
export function createSealStore(env: Env): SealStore | null {
  if (env.EVIDENCE_SEALER === 's3') {
    const client = new S3Client({
      ...(env.AWS_REGION ? { region: env.AWS_REGION } : {}),
      ...(env.EVIDENCE_S3_ENDPOINT ? { endpoint: env.EVIDENCE_S3_ENDPOINT } : {}),
      forcePathStyle: env.EVIDENCE_S3_FORCE_PATH_STYLE,
    });
    console.warn(
      `evidence sealing to s3://${env.EVIDENCE_BUCKET}/${env.EVIDENCE_SEAL_PREFIX}`,
    );
    return new S3SealStore(client, env.EVIDENCE_BUCKET!);
  }
  if (env.EVIDENCE_SEALER === 'local') {
    const dir = path.resolve(env.EVIDENCE_SEAL_DIR);
    console.warn(
      `evidence sealing to ${dir} (same machine: not protected from its admin)`,
    );
    return new LocalDirectorySealStore(dir);
  }
  console.warn('evidence is not sealed (EVIDENCE_SEALER=none)');
  return null;
}
