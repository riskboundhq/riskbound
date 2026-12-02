import { randomUUID } from 'node:crypto';
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectRetentionCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { and, eq, gte } from 'drizzle-orm';
import { events } from '../../src/db/schema';
import { S3SealStore } from '../src/sealing/s3-seal-store';
import { sha256Base64 } from '../src/sealing/seal-store';
import { setup } from './helpers';

// The S3 seal store against a real S3-compatible server with Object Lock:
// MinIO in Docker. Never AWS. Skipped unless S3_TEST_ENDPOINT is set, and
// refused unless it points at this machine. Start MinIO with:
//
//   docker run -d --rm --name riskbound-minio -p 9100:9000 minio/minio server /data
//   S3_TEST_ENDPOINT=http://127.0.0.1:9100 npx vitest run ee/test/s3-seal-store.minio.spec.ts
//
// The client is given MinIO's credentials outright, so the SDK never looks
// for AWS credentials on this machine.
const endpoint = process.env.S3_TEST_ENDPOINT;

describe.skipIf(!endpoint)('S3 seal store against MinIO with Object Lock', () => {
  let client: S3Client;
  let bucket: string;
  let store: S3SealStore;

  beforeAll(async () => {
    const host = new URL(endpoint!).hostname;
    if (!['127.0.0.1', 'localhost', '::1'].includes(host)) {
      throw new Error(`S3_TEST_ENDPOINT must be a local server, not ${host}`);
    }
    client = new S3Client({
      endpoint,
      region: 'us-east-1',
      forcePathStyle: true,
      credentials: {
        accessKeyId: process.env.S3_TEST_ACCESS_KEY ?? 'minioadmin',
        secretAccessKey: process.env.S3_TEST_SECRET_KEY ?? 'minioadmin',
      },
    });
    bucket = `riskbound-test-${randomUUID().slice(0, 8)}`;
    // Object Lock can only be turned on when the bucket is created. It
    // turns on versioning too.
    await client.send(
      new CreateBucketCommand({ Bucket: bucket, ObjectLockEnabledForBucket: true }),
    );
    store = new S3SealStore(client, bucket);
  });

  afterAll(() => client?.destroy());

  it('writes in compliance mode with the retention date, and nobody can delete it', async () => {
    const body = Buffer.from('{"kind":"seal","n":1}\n');
    const retainUntil = new Date(Date.now() + 86_400_000);
    const stored = await store.put('evidence/t/one.jsonl', body, retainUntil);
    expect(stored.versionId).toBeTruthy();
    expect(stored.checksumSha256).toBe(sha256Base64(body));

    const retention = await client.send(
      new GetObjectRetentionCommand({
        Bucket: bucket,
        Key: 'evidence/t/one.jsonl',
        VersionId: stored.versionId,
      }),
    );
    expect(retention.Retention?.Mode).toBe('COMPLIANCE');
    expect(
      Math.abs(retention.Retention!.RetainUntilDate!.getTime() - retainUntil.getTime()),
    ).toBeLessThan(1000);

    // Deleting the version is refused while it is retained.
    await expect(
      client.send(
        new DeleteObjectCommand({
          Bucket: bucket,
          Key: 'evidence/t/one.jsonl',
          VersionId: stored.versionId,
        }),
      ),
    ).rejects.toThrow();
    // A delete without a version only adds a delete marker. The version is
    // still there, and listing versions still finds it.
    await client.send(
      new DeleteObjectCommand({ Bucket: bucket, Key: 'evidence/t/one.jsonl' }),
    );
    expect(await store.list('evidence/t/')).toEqual([
      { key: 'evidence/t/one.jsonl', versionId: stored.versionId },
    ]);
    expect((await store.get('evidence/t/one.jsonl', stored.versionId)).body).toEqual(
      body,
    );
  });

  it('returns the first write for the same bytes and refuses other bytes', async () => {
    const body = Buffer.from('{"kind":"seal","n":2}\n');
    const until = new Date(Date.now() + 86_400_000);
    const first = await store.put('evidence/t/two.jsonl', body, until);
    expect(await store.put('evidence/t/two.jsonl', body, until)).toEqual(first);
    await expect(
      store.put('evidence/t/two.jsonl', Buffer.from('changed\n'), until),
    ).rejects.toThrow(/different content/);
    expect(await store.list('evidence/t/two')).toHaveLength(1);
  });

  it('is refused by S3 when the bytes do not match the checksum we send', async () => {
    await expect(
      client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: 'evidence/t/bad.jsonl',
          Body: Buffer.from('what arrived'),
          ChecksumAlgorithm: 'SHA256',
          ChecksumSHA256: sha256Base64(Buffer.from('what we hashed')),
          ObjectLockMode: 'COMPLIANCE',
          ObjectLockRetainUntilDate: new Date(Date.now() + 86_400_000),
        }),
      ),
    ).rejects.toMatchObject({
      name: expect.stringMatching(/BadDigest|XAmzContentChecksumMismatch|InvalidDigest/),
    });
  });

  it('seals a tenant and catches the newest events deleted afterwards', async () => {
    const t = await setup({ sealStore: store });
    await t.refund(4_000);
    await t.refund(90_000);
    await t.refund(5_000);
    const run = await t.sealing!.sealTenant(t.tenantId);
    expect(run.sealed).toMatchObject([
      { firstSeq: 1, lastSeq: 4, store: 's3', location: bucket },
    ]);
    expect(await t.evidence.verify(t.tenantId)).toMatchObject({
      ok: true,
      seals: { sealedThroughSeq: 4, store: { checked: true, objects: 1 } },
    });

    await t.db
      .delete(events)
      .where(and(eq(events.tenantId, t.tenantId), gte(events.seq, 3)));
    expect(await t.evidence.verify(t.tenantId)).toMatchObject({
      ok: false,
      brokenAtSeq: 3,
      problem: 'sealed_events_missing',
    });
  });
});
