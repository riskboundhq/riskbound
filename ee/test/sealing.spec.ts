import { createPublicKey } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { and, eq, gte } from 'drizzle-orm';
import { verifyExport } from '../../scripts/verify-evidence';
import { loadEnv } from '../../src/config/env';
import { events } from '../../src/db/schema';
import { evidenceSeals } from '../src/db/schema';
import { hashEvent } from '../../src/modules/decisions/event-log';
import { parseSealObject, sealObjectKey } from '../src/sealing/seal-format';
import type { InMemorySealStore } from '../src/sealing/seal-store';
import { LocalDirectorySealStore, sha256Base64 } from '../src/sealing/seal-store';
import { SealFailedError, SealService } from '../src/sealing/seal.service';
import { rowsOf, SwitchableSigner } from '../../test/helpers';
import { setup } from './helpers';

type Setup = Awaited<ReturnType<typeof setup>>;

const store = (t: Setup) => t.sealStore as InMemorySealStore;
const sealing = (t: Setup) => t.sealing!;

// The seal objects as an auditor would download them from the bucket.
async function sealFiles(t: Setup): Promise<string[]> {
  const out: string[] = [];
  for (const v of await store(t).list('evidence/')) {
    out.push((await store(t).get(v.key, v.versionId)).body.toString('utf8'));
  }
  return out;
}

async function standalone(t: Setup, seals?: string[]) {
  const key = createPublicKey((await t.signer!.publicKey()).publicKeyPem);
  return verifyExport(await t.evidence.exportLines(t.tenantId), [key], {
    seals: seals ?? (await sealFiles(t)),
  });
}

// Five events: a policy activation and four decisions.
async function fiveEvents(t: Setup) {
  await t.refund(4_000);
  await t.refund(90_000);
  await t.refund(5_000);
  await t.refund(6_000);
}

describe('sealing', () => {
  it('writes unsealed events as one object under Object Lock and records the seal', async () => {
    const t = await setup();
    await fiveEvents(t);

    const run = await sealing(t).sealTenant(t.tenantId);
    expect(run.ran).toBe(true);
    expect(run.sealed).toHaveLength(1);
    const [seal] = run.sealed;
    const rows = await rowsOf(t);
    const key = sealObjectKey('evidence/', t.tenantId, 1, 5);
    expect(seal).toMatchObject({
      objectKey: key,
      firstSeq: 1,
      lastSeq: 5,
      eventCount: 5,
      prevHash: '0'.repeat(64),
      lastHash: rows[4]!.hash,
      store: 'memory',
      versionId: 'v1',
    });
    // Retained for the configured period, from the time of sealing.
    expect(seal!.retainUntil).toBe(
      new Date(t.clock().getTime() + 2557 * 86_400_000).toISOString(),
    );
    expect(store(t).retention.get(`${key}#v1`)?.toISOString()).toBe(seal!.retainUntil);

    // The object holds the events exactly as the export has them.
    const object = await store(t).get(key, 'v1');
    expect(object.checksumSha256).toBe(seal!.checksumSha256);
    const parsed = parseSealObject(object.body);
    expect(parsed.header).toMatchObject({
      tenant_id: t.tenantId,
      first_seq: 1,
      last_seq: 5,
      event_count: 5,
      last_hash: rows[4]!.hash,
    });
    expect(parsed.events.map((e) => e.hash)).toEqual(rows.map((r) => r.hash));

    const report = await t.evidence.verify(t.tenantId);
    expect(report).toMatchObject({
      ok: true,
      seals: {
        enabled: true,
        count: 1,
        sealedThroughSeq: 5,
        unsealed: null,
        store: { checked: true, objects: 1, newestKey: key, error: null },
        findings: [],
        status: { failures: 0, lastError: null },
      },
    });

    // The export lists the seal, and the standalone checker accepts the
    // export with the object from the bucket.
    const header = JSON.parse((await t.evidence.exportLines(t.tenantId)).split('\n')[0]!);
    expect(header.seals).toEqual([
      expect.objectContaining({
        object_key: key,
        first_seq: 1,
        last_seq: 5,
        last_hash: rows[4]!.hash,
        checksum_sha256: seal!.checksumSha256,
        version_id: 'v1',
      }),
    ]);
    expect(await standalone(t)).toMatchObject({
      ok: true,
      sealedThroughSeq: 5,
      unsealed: null,
      sealFilesChecked: 1,
    });
  });

  it('reports events after the last seal as unsealed, not as a failure', async () => {
    const t = await setup();
    await fiveEvents(t);
    await sealing(t).sealTenant(t.tenantId);
    await t.refund(7_000);
    await t.refund(8_000);

    expect(await t.evidence.verify(t.tenantId)).toMatchObject({
      ok: true,
      problem: null,
      seals: { sealedThroughSeq: 5, unsealed: { fromSeq: 6, toSeq: 7, count: 2 } },
    });
    expect(await standalone(t)).toMatchObject({
      ok: true,
      sealedThroughSeq: 5,
      unsealed: { fromSeq: 6, toSeq: 7, count: 2 },
    });

    // The next run seals only the new events, in a second object that
    // follows on from the first.
    const next = await sealing(t).sealTenant(t.tenantId);
    expect(next.sealed.map((s) => [s.firstSeq, s.lastSeq])).toEqual([[6, 7]]);
    expect(next.sealed[0]!.prevHash).toBe((await rowsOf(t))[4]!.hash);
    expect(await t.evidence.verify(t.tenantId)).toMatchObject({
      ok: true,
      seals: { count: 2, sealedThroughSeq: 7, unsealed: null },
    });
    // Nothing new: nothing written.
    expect((await sealing(t).sealTenant(t.tenantId)).sealed).toEqual([]);
    expect(await store(t).list('')).toHaveLength(2);
  });

  it('splits a long run of events into several objects', async () => {
    const t = await setup();
    await fiveEvents(t);
    const small = new SealService(t.db, store(t), t.clock, {
      prefix: 'evidence/',
      retentionDays: 1,
      maxEventsPerSeal: 2,
    });
    const run = await small.sealTenant(t.tenantId);
    expect(run.sealed.map((s) => [s.firstSeq, s.lastSeq])).toEqual([
      [1, 2],
      [3, 4],
      [5, 5],
    ]);
    expect(await t.evidence.verify(t.tenantId)).toMatchObject({
      ok: true,
      seals: { count: 3, sealedThroughSeq: 5, findings: [] },
    });
    expect(await standalone(t)).toMatchObject({ ok: true, sealFilesChecked: 3 });
  });
});

describe('verify against seals', () => {
  it('catches the newest events deleted after a seal', async () => {
    const t = await setup();
    await fiveEvents(t);
    await sealing(t).sealTenant(t.tenantId);

    // Someone with write access to the database removes the last two
    // events. What is left is a shorter chain that still checks out.
    await t.db
      .delete(events)
      .where(and(eq(events.tenantId, t.tenantId), gte(events.seq, 4)));

    const report = await t.evidence.verify(t.tenantId);
    expect(report).toMatchObject({
      ok: false,
      brokenAtSeq: 4,
      problem: 'sealed_events_missing',
      chain: { ok: true },
      signatures: { invalid: 0 },
      seals: { sealedThroughSeq: 5, unsealed: null },
    });
    expect(report.seals.findings[0]).toMatchObject({
      problem: 'sealed_events_missing',
      seq: 4,
    });

    // The standalone checker catches it from the seal object alone.
    expect(await standalone(t)).toMatchObject({
      ok: false,
      brokenAtSeq: 4,
      problem: 'sealed_events_missing',
    });
  });

  it('catches the deletion even when the seal records are deleted too', async () => {
    const t = await setup();
    await fiveEvents(t);
    await sealing(t).sealTenant(t.tenantId);
    await t.db
      .delete(events)
      .where(and(eq(events.tenantId, t.tenantId), gte(events.seq, 4)));
    await t.db.delete(evidenceSeals).where(eq(evidenceSeals.tenantId, t.tenantId));

    const report = await t.evidence.verify(t.tenantId);
    expect(report).toMatchObject({
      ok: false,
      brokenAtSeq: 4,
      problem: 'sealed_events_missing',
    });
    expect(report.seals.findings.map((f) => f.problem)).toEqual([
      'sealed_events_missing',
      'seal_record_missing',
    ]);

    // The export no longer lists the seal, but the object from the bucket
    // still holds events 4 and 5.
    const header = JSON.parse((await t.evidence.exportLines(t.tenantId)).split('\n')[0]!);
    expect(header.seals).toEqual([]);
    expect(await standalone(t)).toMatchObject({
      ok: false,
      brokenAtSeq: 4,
      problem: 'sealed_events_missing',
    });
  });

  it('catches a sealed event that was changed, rehashed and re-signed with the real key', async () => {
    const signer = new SwitchableSigner();
    const t = await setup({ signer });
    await fiveEvents(t);
    await sealing(t).sealTenant(t.tenantId);

    // The worst case: someone has the database and the signing key. They
    // turn the blocked refund into an allowed one and rebuild everything
    // after it. Chain and signatures check out; only the seal disagrees.
    const rows = await rowsOf(t);
    let prevHash = rows[1]!.hash;
    for (const row of rows.slice(2)) {
      const payload =
        row.seq === 3 ? { ...row.payload, outcome: 'allow', reasons: [] } : row.payload;
      const hash = hashEvent({ ...row, payload, prevHash });
      const signed = await signer.inner.sign(Buffer.from(hash, 'hex'));
      await t.db
        .update(events)
        .set({ payload, prevHash, hash, signature: signed.signature })
        .where(eq(events.id, row.id));
      prevHash = hash;
    }

    const report = await t.evidence.verify(t.tenantId);
    expect(report).toMatchObject({
      ok: false,
      brokenAtSeq: 3,
      problem: 'sealed_event_changed',
      chain: { ok: true },
      signatures: { invalid: 0 },
    });
    expect(await standalone(t)).toMatchObject({
      ok: false,
      brokenAtSeq: 3,
      problem: 'sealed_event_changed',
    });
    // Without the seal object, the export alone looks fine apart from the
    // seal list in its own header, which still has the old last hash.
    expect(await standalone(t, [])).toMatchObject({
      ok: false,
      brokenAtSeq: 5,
      problem: 'sealed_event_changed',
    });
  });

  it('catches a changed event in an older seal, and says which event', async () => {
    const signer = new SwitchableSigner();
    const t = await setup({ signer });
    await fiveEvents(t);
    await sealing(t).sealTenant(t.tenantId);
    await t.refund(7_000);
    await sealing(t).sealTenant(t.tenantId);

    const rows = await rowsOf(t);
    let prevHash = rows[0]!.hash;
    for (const row of rows.slice(1)) {
      const payload =
        row.seq === 2 ? { ...row.payload, reasons: ['edited'] } : row.payload;
      const hash = hashEvent({ ...row, payload, prevHash });
      const signed = await signer.inner.sign(Buffer.from(hash, 'hex'));
      await t.db
        .update(events)
        .set({ payload, prevHash, hash, signature: signed.signature })
        .where(eq(events.id, row.id));
      prevHash = hash;
    }

    const report = await t.evidence.verify(t.tenantId);
    expect(report).toMatchObject({
      ok: false,
      brokenAtSeq: 2,
      problem: 'sealed_event_changed',
    });
  });

  it('reports an object in the store that has no seal record', async () => {
    const t = await setup();
    await fiveEvents(t);
    await sealing(t).sealTenant(t.tenantId);
    await t.db.delete(evidenceSeals).where(eq(evidenceSeals.tenantId, t.tenantId));

    expect(await t.evidence.verify(t.tenantId)).toMatchObject({
      ok: false,
      brokenAtSeq: 5,
      problem: 'seal_record_missing',
      seals: { count: 0, sealedThroughSeq: 5 },
    });
  });

  it('reports a second version with other content under a seal key', async () => {
    const t = await setup();
    await fiveEvents(t);
    const [seal] = (await sealing(t).sealTenant(t.tenantId)).sealed;
    store(t).addVersion(seal!.objectKey, Buffer.from('{"kind":"seal"}\n'));

    expect(await t.evidence.verify(t.tenantId)).toMatchObject({
      ok: false,
      problem: 'seal_object_mismatch',
    });
  });

  it('fails the check when the seal store cannot be read', async () => {
    const t = await setup();
    await fiveEvents(t);
    await sealing(t).sealTenant(t.tenantId);
    store(t).failing = true;

    expect(await t.evidence.verify(t.tenantId)).toMatchObject({
      ok: false,
      brokenAtSeq: null,
      problem: 'seal_store_unavailable',
      seals: { store: { checked: false, error: 'seal store is unreachable' } },
    });
  });

  it('reports no seals and checks nothing when no store is configured', async () => {
    const t = await setup({ sealStore: null });
    await t.refund(4_000);
    expect(await t.evidence.verify(t.tenantId)).toMatchObject({
      ok: true,
      seals: {
        enabled: false,
        count: 0,
        unsealed: { fromSeq: 1, toSeq: 2, count: 2 },
        store: { checked: false },
      },
    });
  });
});

describe('when sealing fails', () => {
  it('records the failure, keeps deciding, backs off and seals once the store is back', async () => {
    const t = await setup();
    await fiveEvents(t);
    store(t).failing = true;

    await expect(sealing(t).sealTenant(t.tenantId)).rejects.toBeInstanceOf(
      SealFailedError,
    );
    await expect(sealing(t).sealTenant(t.tenantId)).rejects.toMatchObject({
      status: 503,
      code: 'seal_failed',
    });
    const status = await sealing(t).status(t.tenantId);
    expect(status).toMatchObject({
      failures: 2,
      lastError: 'SealStoreError: seal store is unreachable',
      lastSuccessAt: null,
      // 60 s after the first failure, 120 s after the second.
      nextAttemptAt: new Date(t.clock().getTime() + 120_000).toISOString(),
    });
    expect(await t.db.select().from(evidenceSeals)).toEqual([]);

    // Decisions do not wait for sealing.
    await expect(t.refund(4_000)).resolves.toMatchObject({ outcome: 'allow' });

    // The failure shows in verify, which still passes: nothing is wrong
    // with the log, it is only not sealed yet.
    store(t).failing = false;
    expect(await t.evidence.verify(t.tenantId)).toMatchObject({
      ok: true,
      seals: {
        count: 0,
        unsealed: { fromSeq: 1, toSeq: 6 },
        status: { failures: 2, lastError: expect.stringContaining('unreachable') },
      },
    });

    // The schedule leaves the tenant alone during the backoff, then seals.
    expect(await sealing(t).sealDue()).toEqual({ tenants: 0, seals: 0, failed: 0 });
    t.advance(121);
    expect(await sealing(t).sealDue()).toEqual({ tenants: 1, seals: 1, failed: 0 });
    expect(await sealing(t).status(t.tenantId)).toMatchObject({
      failures: 0,
      lastError: null,
      nextAttemptAt: null,
      lastSuccessAt: t.clock().toISOString(),
    });
    expect(await sealing(t).sealDue()).toEqual({ tenants: 0, seals: 0, failed: 0 });
  });

  it('writes the same object again after a seal whose record was lost', async () => {
    const t = await setup();
    await fiveEvents(t);
    const [first] = (await sealing(t).sealTenant(t.tenantId)).sealed;
    // As if the record insert had failed after the object was written.
    await t.db.delete(evidenceSeals).where(eq(evidenceSeals.tenantId, t.tenantId));
    t.advance(60);

    const [again] = (await sealing(t).sealTenant(t.tenantId)).sealed;
    expect(again).toMatchObject({
      objectKey: first!.objectKey,
      versionId: first!.versionId,
      checksumSha256: first!.checksumSha256,
    });
    expect(await store(t).list('')).toHaveLength(1);
    expect(await t.evidence.verify(t.tenantId)).toMatchObject({ ok: true });
  });

  it('refuses to seal a chain that does not add up', async () => {
    const t = await setup();
    await fiveEvents(t);
    await t.db
      .update(events)
      .set({ payload: { tampered: true } })
      .where(and(eq(events.tenantId, t.tenantId), eq(events.seq, 3)));

    await expect(sealing(t).sealTenant(t.tenantId)).rejects.toThrow(
      /refusing to seal: event 3 does not match its hash/,
    );
    expect(await store(t).list('')).toEqual([]);
    expect(await sealing(t).status(t.tenantId)).toMatchObject({ failures: 1 });
  });
});

describe('local directory store, for development', () => {
  it('writes once, accepts the same bytes again and refuses other bytes', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'riskbound-seal-store-'));
    const local = new LocalDirectorySealStore(dir);
    const body = Buffer.from('{"kind":"seal"}\n');
    const first = await local.put('evidence/t1/a.jsonl', body);
    expect(first.checksumSha256).toBe(sha256Base64(body));
    expect(await local.put('evidence/t1/a.jsonl', body)).toEqual(first);
    await expect(local.put('evidence/t1/a.jsonl', Buffer.from('other'))).rejects.toThrow(
      /different content/,
    );
    expect(await local.list('evidence/t1/')).toEqual([
      { key: 'evidence/t1/a.jsonl', versionId: first.versionId },
    ]);
    expect((await local.get('evidence/t1/a.jsonl', first.versionId)).body).toEqual(body);
    await expect(local.put('../escape.jsonl', body)).rejects.toThrow(/Bad object key/);
  });

  it('seals and verifies end to end', async () => {
    const t = await setup({
      sealStore: new LocalDirectorySealStore(
        mkdtempSync(path.join(tmpdir(), 'riskbound-seals-')),
      ),
    });
    await fiveEvents(t);
    await t.sealing!.sealTenant(t.tenantId);
    expect(await t.evidence.verify(t.tenantId)).toMatchObject({
      ok: true,
      seals: { count: 1, sealedThroughSeq: 5, store: { checked: true } },
    });
  });
});

describe('sealer config', () => {
  const base = {
    DATABASE_URL: 'postgres://x',
    REDIS_URL: 'redis://x',
    EVIDENCE_SIGNER: 'kms',
    EVIDENCE_KMS_KEY_ID: 'alias/riskbound-evidence',
  };

  it('is optional, in production too, and off by default', () => {
    expect(loadEnv(base).EVIDENCE_SEALER).toBe('none');
    expect(loadEnv({ ...base, NODE_ENV: 'production' }).EVIDENCE_SEALER).toBe('none');
    expect(
      loadEnv({ ...base, NODE_ENV: 'production', EVIDENCE_SEALER: 'local' })
        .EVIDENCE_SEALER,
    ).toBe('local');
  });

  it('needs a bucket for S3, and takes an S3-compatible endpoint', () => {
    expect(() => loadEnv({ ...base, EVIDENCE_SEALER: 's3' })).toThrow(/EVIDENCE_BUCKET/);
    const env = loadEnv({
      ...base,
      NODE_ENV: 'production',
      EVIDENCE_SEALER: 's3',
      EVIDENCE_BUCKET: 'riskbound-evidence',
      EVIDENCE_S3_ENDPOINT: 'https://s3.example.com',
      EVIDENCE_S3_FORCE_PATH_STYLE: 'true',
    });
    expect(env).toMatchObject({
      EVIDENCE_SEALER: 's3',
      EVIDENCE_S3_ENDPOINT: 'https://s3.example.com',
      EVIDENCE_S3_FORCE_PATH_STYLE: true,
    });
  });
});
