import {
  GetObjectCommand,
  ListObjectVersionsCommand,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import {
  SealStoreError,
  sha256Base64,
  type ObjectVersionRef,
  type SealStore,
  type StoredObject,
} from './seal-store';

// Writes sealed evidence to an S3 bucket with Object Lock. The bucket must
// have Object Lock enabled, which also turns on versioning. Each object is
// written in compliance mode with its own retain-until date, so nobody,
// including the account root user, can delete or change it before then.
//
// Checked against @aws-sdk/client-s3 3.1183: PutObject takes ObjectLockMode
// "COMPLIANCE" and ObjectLockRetainUntilDate. S3 requires Content-MD5 or a
// flexible checksum on any upload with a retention period; we send
// ChecksumAlgorithm "SHA256" with our own ChecksumSHA256, so S3 refuses the
// upload if the bytes it received differ from the bytes we hashed.
// IfNoneMatch "*" makes a second write to the same key fail with 412 rather
// than add a version.
export class S3SealStore implements SealStore {
  readonly kind = 's3';

  constructor(
    private readonly client: S3Client,
    readonly location: string,
    private readonly timeoutMs = 10_000,
  ) {}

  async put(key: string, body: Buffer, retainUntil: Date): Promise<StoredObject> {
    const checksum = sha256Base64(body);
    try {
      const out = await this.client.send(
        new PutObjectCommand({
          Bucket: this.location,
          Key: key,
          Body: body,
          ContentType: 'application/x-ndjson',
          ChecksumAlgorithm: 'SHA256',
          ChecksumSHA256: checksum,
          ObjectLockMode: 'COMPLIANCE',
          ObjectLockRetainUntilDate: retainUntil,
          IfNoneMatch: '*',
        }),
        { abortSignal: AbortSignal.timeout(this.timeoutMs) },
      );
      if (!out.VersionId || out.VersionId === 'null') {
        throw new SealStoreError(
          `Bucket ${this.location} returned no version id. Object Lock needs a versioned bucket`,
        );
      }
      if (out.ChecksumSHA256 && out.ChecksumSHA256 !== checksum) {
        throw new SealStoreError(`S3 stored ${key} with a different checksum`);
      }
      return { versionId: out.VersionId, checksumSha256: checksum };
    } catch (err) {
      if (!isPreconditionFailed(err)) throw err;
      // The key exists. That is fine only if it holds these exact bytes:
      // an earlier attempt wrote the object and then failed to record it.
      const existing = await this.getLatest(key);
      if (!existing.body.equals(body)) {
        throw new SealStoreError(`${key} already exists with different content`);
      }
      return { versionId: existing.versionId, checksumSha256: checksum };
    }
  }

  async get(key: string, versionId: string) {
    const out = await this.client.send(
      new GetObjectCommand({
        Bucket: this.location,
        Key: key,
        VersionId: versionId,
        // Asks S3 for the stored checksum, and the SDK checks the bytes
        // against it as they arrive.
        ChecksumMode: 'ENABLED',
      }),
      { abortSignal: AbortSignal.timeout(this.timeoutMs) },
    );
    if (!out.Body) throw new SealStoreError(`${key} has no body`);
    const body = Buffer.from(await out.Body.transformToByteArray());
    const checksumSha256 = sha256Base64(body);
    if (out.ChecksumSHA256 && out.ChecksumSHA256 !== checksumSha256) {
      throw new SealStoreError(`${key} does not match its stored checksum`);
    }
    return { body, checksumSha256 };
  }

  async list(prefix: string): Promise<ObjectVersionRef[]> {
    const out: ObjectVersionRef[] = [];
    let keyMarker: string | undefined;
    let versionIdMarker: string | undefined;
    for (;;) {
      const page = await this.client.send(
        new ListObjectVersionsCommand({
          Bucket: this.location,
          Prefix: prefix,
          KeyMarker: keyMarker,
          VersionIdMarker: versionIdMarker,
        }),
        { abortSignal: AbortSignal.timeout(this.timeoutMs) },
      );
      for (const v of page.Versions ?? []) {
        if (v.Key && v.VersionId) out.push({ key: v.Key, versionId: v.VersionId });
      }
      if (!page.IsTruncated) break;
      keyMarker = page.NextKeyMarker;
      versionIdMarker = page.NextVersionIdMarker;
    }
    return out.sort((a, b) => a.key.localeCompare(b.key));
  }

  private async getLatest(key: string) {
    const out = await this.client.send(
      new GetObjectCommand({ Bucket: this.location, Key: key, ChecksumMode: 'ENABLED' }),
      { abortSignal: AbortSignal.timeout(this.timeoutMs) },
    );
    if (!out.Body || !out.VersionId) throw new SealStoreError(`${key} has no body`);
    return {
      versionId: out.VersionId,
      body: Buffer.from(await out.Body.transformToByteArray()),
    };
  }
}

function isPreconditionFailed(err: unknown): boolean {
  const e = err as { name?: string; $metadata?: { httpStatusCode?: number } };
  return e?.name === 'PreconditionFailed' || e?.$metadata?.httpStatusCode === 412;
}
