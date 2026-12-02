import { createHash } from 'node:crypto';
import { chmod, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

// The seal store port. Sealed evidence is written outside our database to a
// store that will not let anyone change or delete it: an S3 bucket with
// Object Lock in compliance mode in production. See docs/adr/0009.

export type SealStoreKind = 's3' | 'local' | 'memory';

export interface StoredObject {
  versionId: string;
  // Base64 SHA-256 of the bytes, the way S3 reports ChecksumSHA256.
  checksumSha256: string;
}

export interface ObjectVersionRef {
  key: string;
  versionId: string;
}

export interface SealStore {
  readonly kind: SealStoreKind;
  // The bucket name or directory, recorded with each seal.
  readonly location: string;
  // Writes an object that cannot be changed or deleted until retainUntil.
  // Writing the same bytes to the same key again returns the first write.
  // Different bytes under a key that exists are refused.
  put(key: string, body: Buffer, retainUntil: Date): Promise<StoredObject>;
  // One version of an object, with its checksum checked on the way in.
  get(key: string, versionId: string): Promise<{ body: Buffer; checksumSha256: string }>;
  // Every version of every object under the prefix. Delete markers are left
  // out: a delete marker hides an object, it does not remove it.
  list(prefix: string): Promise<ObjectVersionRef[]>;
}

export function sha256Base64(body: Buffer): string {
  return createHash('sha256').update(body).digest('base64');
}

export class SealStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SealStoreError';
  }
}

// Keeps objects in memory. For tests: it behaves like a versioned bucket
// with Object Lock, so it has no way to delete anything.
export class InMemorySealStore implements SealStore {
  readonly kind = 'memory';
  readonly location = 'memory';
  private readonly objects = new Map<string, { versionId: string; body: Buffer }[]>();
  private nextVersion = 1;
  // Set to make every call fail, like S3 being unreachable.
  failing = false;
  readonly retention = new Map<string, Date>();

  async put(key: string, body: Buffer, retainUntil: Date): Promise<StoredObject> {
    this.check();
    const versions = this.objects.get(key) ?? [];
    const latest = versions.at(-1);
    if (latest) {
      if (!latest.body.equals(body)) {
        throw new SealStoreError(`${key} already exists with different content`);
      }
      return { versionId: latest.versionId, checksumSha256: sha256Base64(latest.body) };
    }
    const versionId = `v${this.nextVersion++}`;
    this.objects.set(key, [{ versionId, body: Buffer.from(body) }]);
    this.retention.set(`${key}#${versionId}`, retainUntil);
    return { versionId, checksumSha256: sha256Base64(body) };
  }

  async get(key: string, versionId: string) {
    this.check();
    const found = this.objects.get(key)?.find((v) => v.versionId === versionId);
    if (!found) throw new SealStoreError(`${key} version ${versionId} not found`);
    return { body: Buffer.from(found.body), checksumSha256: sha256Base64(found.body) };
  }

  async list(prefix: string): Promise<ObjectVersionRef[]> {
    this.check();
    return [...this.objects.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .flatMap(([key, versions]) =>
        versions.map((v) => ({ key, versionId: v.versionId })),
      )
      .sort((a, b) => a.key.localeCompare(b.key));
  }

  // For tests: what someone with write access to the bucket, but not to
  // delete, could do. S3 keeps the old version under Object Lock.
  addVersion(key: string, body: Buffer): string {
    const versionId = `v${this.nextVersion++}`;
    const versions = this.objects.get(key) ?? [];
    versions.push({ versionId, body: Buffer.from(body) });
    this.objects.set(key, versions);
    return versionId;
  }

  private check() {
    if (this.failing) throw new SealStoreError('seal store is unreachable');
  }
}

// Writes each object once to a local directory and makes it read-only. For
// development only: anyone with the disk can still delete it. The version
// id is taken from the content, so writing the same bytes again is a no-op.
export class LocalDirectorySealStore implements SealStore {
  readonly kind = 'local';

  constructor(readonly location: string) {}

  async put(key: string, body: Buffer): Promise<StoredObject> {
    const file = this.fileFor(key);
    await mkdir(path.dirname(file), { recursive: true });
    try {
      await writeFile(file, body, { flag: 'wx' });
      await chmod(file, 0o444);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      const existing = await readFile(file);
      if (!existing.equals(body)) {
        throw new SealStoreError(`${key} already exists with different content`);
      }
    }
    return { versionId: versionOf(body), checksumSha256: sha256Base64(body) };
  }

  async get(key: string, versionId: string) {
    const body = await readFile(this.fileFor(key));
    if (versionOf(body) !== versionId) {
      throw new SealStoreError(`${key} version ${versionId} not found`);
    }
    return { body, checksumSha256: sha256Base64(body) };
  }

  async list(prefix: string): Promise<ObjectVersionRef[]> {
    const out: ObjectVersionRef[] = [];
    const walk = async (dir: string): Promise<void> => {
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
        throw err;
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else {
          const key = path.relative(this.location, full).split(path.sep).join('/');
          if (key.startsWith(prefix)) {
            out.push({ key, versionId: versionOf(await readFile(full)) });
          }
        }
      }
    };
    await walk(this.location);
    return out.sort((a, b) => a.key.localeCompare(b.key));
  }

  private fileFor(key: string): string {
    const file = path.resolve(this.location, key);
    if (!file.startsWith(path.resolve(this.location) + path.sep)) {
      throw new SealStoreError(`Bad object key ${key}`);
    }
    return file;
  }
}

function versionOf(body: Buffer): string {
  return `local-${createHash('sha256').update(body).digest('hex').slice(0, 16)}`;
}
