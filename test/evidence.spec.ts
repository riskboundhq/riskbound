import { createPublicKey, generateKeyPairSync } from 'node:crypto';
import { and, asc, count, eq } from 'drizzle-orm';
import { verifyExport } from '../scripts/verify-evidence';
import { EvidenceUnavailableError } from '../src/common/errors';
import { loadEnv } from '../src/config/env';
import { decisions, events, signingKeys } from '../src/db/schema';
import { EventLog, hashEvent } from '../src/modules/decisions/event-log';
import { createSigner } from '../src/modules/evidence/create-signer';
import { LocalEd25519Signer } from '../src/modules/evidence/signer';
import {
  checkBoth,
  newSigningKey,
  publicKeyOf,
  rowsOf,
  setup,
  SwitchableSigner,
} from './helpers';

type Setup = Awaited<ReturnType<typeof setup>>;

describe('signing on append', () => {
  it('signs every event with the configured key, and both checkers accept it', async () => {
    const t = await setup();
    const d = await t.refund(48_000);
    await t.approvals.resolve(t.tenantId, d.approval!.id, {
      approve: true,
      resolvedBy: 'dana',
    });
    await t.decisions.reportResult(t.tenantId, d.id, { status: 'executed' });
    await t.agents.setKillSwitch(t.tenantId, true, 'on-call', 'drill');
    // The kill switch raises an alert, and an alert is on the record too
    // (docs/adr/0042).
    await t.alerts.settled();

    const { keyId } = await t.signer!.publicKey();
    const rows = await rowsOf(t);
    expect(rows).toHaveLength(6);
    for (const row of rows) {
      expect(row.signature).toMatch(/^[A-Za-z0-9+/]+=*$/);
      expect(row.signingKeyId).toBe(keyId);
      expect(row.signatureAlg).toBe('ed25519');
    }

    const { endpoint, standalone } = await checkBoth(t);
    expect(endpoint).toMatchObject({
      ok: true,
      checked: 6,
      brokenAtSeq: null,
      problem: null,
      fullySigned: true,
      signatures: { signed: 6, unsigned: 0, invalid: 0, keyIds: [keyId] },
    });
    expect(standalone).toMatchObject({ ok: true, checked: 6, signed: 6, invalid: 0 });
  });

  it('leaves what is hashed unchanged: the hash ignores the signature columns', async () => {
    const t = await setup();
    await t.refund(4_000);
    const [, row] = await rowsOf(t);
    expect(
      hashEvent({
        tenantId: row!.tenantId,
        type: row!.type,
        decisionId: row!.decisionId,
        payload: row!.payload,
        seq: row!.seq,
        prevHash: row!.prevHash,
        createdAt: row!.createdAt,
      }),
    ).toBe(row!.hash);
  });

  it('exports a header with the public key, then one line per event', async () => {
    const t = await setup();
    await t.refund(4_000);
    const lines = (await t.evidence.exportLines(t.tenantId))
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    const key = await t.signer!.publicKey();
    expect(lines[0]).toMatchObject({
      kind: 'header',
      format: 'riskbound-evidence-v1',
      tenant_id: t.tenantId,
      event_count: 2,
      key_ids: [key.keyId],
      keys: [
        { key_id: key.keyId, algorithm: 'ed25519', public_key_pem: key.publicKeyPem },
      ],
    });
    expect(lines.slice(1).map((l) => [l.kind, l.seq, l.type])).toEqual([
      ['event', 1, 'policy.activated'],
      ['event', 2, 'decision.made'],
    ]);
  });
});

describe('tampering', () => {
  it('catches a forged signature', async () => {
    const t = await setup();
    await t.refund(4_000);
    await t.refund(90_000);
    const [, , third] = await rowsOf(t);
    const bytes = Buffer.from(third!.signature!, 'base64');
    bytes[10] = bytes[10]! ^ 0x01;
    await t.db
      .update(events)
      .set({ signature: bytes.toString('base64') })
      .where(eq(events.id, third!.id));

    const { endpoint, standalone } = await checkBoth(t);
    expect(endpoint).toMatchObject({
      ok: false,
      brokenAtSeq: 3,
      problem: 'bad_signature',
      chain: { ok: true },
      signatures: { invalid: 1, firstInvalidSeq: 3 },
    });
    expect(standalone).toMatchObject({
      ok: false,
      brokenAtSeq: 3,
      problem: 'bad_signature',
    });
  });

  it('catches an edited payload even when the whole chain is rehashed to match', async () => {
    const t = await setup();
    await t.refund(4_000);
    await t.refund(90_000);
    await t.refund(5_000);

    // Someone with write access to the database turns the blocked refund
    // into an allowed one and recomputes every hash after it. The chain
    // then adds up, but they cannot sign without the key.
    const rows = await rowsOf(t);
    let prevHash = rows[1]!.hash;
    for (const row of rows.slice(2)) {
      const payload =
        row.seq === 3 ? { ...row.payload, outcome: 'allow', reasons: [] } : row.payload;
      const hash = hashEvent({
        tenantId: row.tenantId,
        type: row.type,
        decisionId: row.decisionId,
        payload,
        seq: row.seq,
        prevHash,
        createdAt: row.createdAt,
      });
      await t.db
        .update(events)
        .set({ payload, prevHash, hash })
        .where(eq(events.id, row.id));
      prevHash = hash;
    }

    const { endpoint, standalone } = await checkBoth(t);
    expect(endpoint).toMatchObject({
      ok: false,
      brokenAtSeq: 3,
      problem: 'bad_signature',
      chain: { ok: true, brokenAtSeq: null },
      signatures: { invalid: 2 },
    });
    expect(standalone).toMatchObject({
      ok: false,
      brokenAtSeq: 3,
      problem: 'bad_signature',
    });
  });

  it('catches an edited payload that was not rehashed, as a broken chain', async () => {
    const t = await setup();
    await t.refund(4_000);
    await t.refund(90_000);
    await t.db
      .update(events)
      .set({ payload: { outcome: 'allow', tampered: true } })
      .where(and(eq(events.tenantId, t.tenantId), eq(events.seq, 3)));

    const { endpoint, standalone } = await checkBoth(t);
    expect(endpoint).toMatchObject({ ok: false, brokenAtSeq: 3, problem: 'chain' });
    expect(standalone).toMatchObject({ ok: false, brokenAtSeq: 3, problem: 'chain' });
  });

  it('catches a signature that was stripped', async () => {
    const t = await setup();
    await t.refund(4_000);
    await t.db
      .update(events)
      .set({ signature: null, signingKeyId: null, signatureAlg: null })
      .where(and(eq(events.tenantId, t.tenantId), eq(events.seq, 2)));

    const { endpoint, standalone } = await checkBoth(t);
    expect(endpoint).toMatchObject({
      ok: false,
      brokenAtSeq: 2,
      problem: 'unsigned_after_signed',
    });
    expect(standalone).toMatchObject({
      ok: false,
      brokenAtSeq: 2,
      problem: 'unsigned_after_signed',
    });
  });

  it("refuses an export re-signed with someone else's key", async () => {
    const t = await setup();
    await t.refund(4_000);
    const otherKey = generateKeyPairSync('ed25519').publicKey;
    expect(
      verifyExport(await t.evidence.exportLines(t.tenantId), [otherKey]),
    ).toMatchObject({
      ok: false,
      brokenAtSeq: 1,
      problem: 'bad_signature',
    });
  });

  it('catches events cut from the end of an export, by the header count', async () => {
    const t = await setup();
    await t.refund(4_000);
    const text = await t.evidence.exportLines(t.tenantId);
    const cut = text.trim().split('\n').slice(0, -1).join('\n');
    expect(verifyExport(cut, [await publicKeyOf(t)])).toMatchObject({
      ok: false,
      problem: 'count_mismatch',
    });
  });
});

describe('unsigned legacy events', () => {
  it('reports events from before signing as unsigned, without failing the check', async () => {
    // Phase 1 and 2 events: no signer.
    const t = await setup({ signer: null });
    await t.refund(4_000);
    await t.refund(5_000);
    const legacy = await t.evidence.verify(t.tenantId);
    expect(legacy).toMatchObject({
      ok: true,
      fullySigned: false,
      signatures: { signed: 0, unsigned: 3, legacyUnsignedThroughSeq: 3 },
    });

    // Signing is turned on. New events are signed, old ones stay as they were.
    const signer = new LocalEd25519Signer(newSigningKey());
    const signedLog = new EventLog(signer);
    await t.db.transaction((tx) =>
      signedLog.append(tx, t.clock(), {
        tenantId: t.tenantId,
        type: 'tenant.kill_switch_changed',
        decisionId: null,
        payload: { on: true, actor: 'on-call', reason: 'drill' },
      }),
    );

    await t.signingKeys.register(await signer.publicKey(), t.clock());
    const evidence = t.evidence;
    const report = await evidence.verify(t.tenantId);
    expect(report).toMatchObject({
      ok: true,
      checked: 4,
      fullySigned: false,
      signatures: { signed: 1, unsigned: 3, invalid: 0, legacyUnsignedThroughSeq: 3 },
    });

    const text = await evidence.exportLines(t.tenantId);
    const key = createPublicKey((await signer.publicKey()).publicKeyPem);
    expect(verifyExport(text, [key])).toMatchObject({
      ok: true,
      signed: 1,
      unsigned: 3,
      legacyUnsignedThroughSeq: 3,
    });
    // An auditor who wants every event signed can ask for that.
    expect(verifyExport(text, [key], { requireSigned: true })).toMatchObject({
      ok: false,
      brokenAtSeq: 1,
      problem: 'unsigned',
    });
  });
});

describe('when the signer fails', () => {
  it('records nothing and answers with an error, so the SDK blocks', async () => {
    const signer = new SwitchableSigner();
    const t = await setup({ signer });
    await t.refund(4_000);

    signer.failing = true;
    await expect(t.refund(4_000)).rejects.toBeInstanceOf(EvidenceUnavailableError);
    await expect(t.refund(4_000)).rejects.toMatchObject({
      status: 503,
      code: 'evidence_unavailable',
    });

    // The decision row was rolled back with the event: no unrecorded action.
    const [decided] = await t.db
      .select({ n: count() })
      .from(decisions)
      .where(eq(decisions.tenantId, t.tenantId));
    expect(decided!.n).toBe(1);
    expect(await rowsOf(t)).toHaveLength(2);

    // An approval cannot be resolved without being recorded either.
    signer.failing = false;
    const pending = await t.refund(48_000);
    signer.failing = true;
    await expect(
      t.approvals.resolve(t.tenantId, pending.approval!.id, {
        approve: true,
        resolvedBy: 'dana',
      }),
    ).rejects.toBeInstanceOf(EvidenceUnavailableError);
    signer.failing = false;
    expect((await t.decisions.get(t.tenantId, pending.id)).status).toBe(
      'pending_approval',
    );

    // Once the signer is back, the log carries on with no gap.
    await t.refund(4_000);
    expect(await t.evidence.verify(t.tenantId)).toMatchObject({
      ok: true,
      checked: 4,
      fullySigned: true,
    });
  });
});

describe('key rotation', () => {
  // Appends one event signed by `signer`, the way the app does after a
  // restart with a new key.
  const appendWith = (t: Setup, signer: LocalEd25519Signer) =>
    t.db.transaction((tx) =>
      new EventLog(signer).append(tx, t.clock(), {
        tenantId: t.tenantId,
        type: 'tenant.kill_switch_changed',
        decisionId: null,
        payload: { on: false, actor: 'on-call', reason: 'rotation drill' },
      }),
    );

  it('verifies events signed by an old key and a new key, from the endpoint and the export', async () => {
    const t = await setup();
    await t.refund(4_000);
    const oldKey = await t.signer!.publicKey();

    // The server restarts with a new key. It registers it before signing.
    t.advance(3600);
    const next = new LocalEd25519Signer(newSigningKey());
    const newKey = await next.publicKey();
    await t.signingKeys.register(newKey, t.clock());
    await appendWith(t, next);

    expect(await t.evidence.verify(t.tenantId)).toMatchObject({
      ok: true,
      checked: 3,
      problem: null,
      fullySigned: true,
      signatures: {
        signed: 3,
        invalid: 0,
        keyIds: [oldKey.keyId, newKey.keyId].sort(),
      },
    });

    // The export carries both public keys, in the order they were first used.
    const text = await t.evidence.exportLines(t.tenantId);
    const header = JSON.parse(text.split('\n')[0]!);
    expect(header.keys.map((k: { key_id: string }) => k.key_id)).toEqual([
      oldKey.keyId,
      newKey.keyId,
    ]);

    // The standalone checker needs both keys, and says so with one missing.
    const both = [
      createPublicKey(oldKey.publicKeyPem),
      createPublicKey(newKey.publicKeyPem),
    ];
    expect(verifyExport(text, both)).toMatchObject({ ok: true, signed: 3, invalid: 0 });
    expect(verifyExport(text, [both[1]!])).toMatchObject({
      ok: false,
      brokenAtSeq: 1,
      problem: 'bad_signature',
    });
  });

  it('lists the keys that signed the tenant, with their periods and events', async () => {
    const t = await setup();
    await t.refund(4_000);
    const oldKey = await t.signer!.publicKey();
    t.advance(3600);
    const next = new LocalEd25519Signer(newSigningKey());
    const newKey = await next.publicKey();
    await t.signingKeys.register(newKey, t.clock());
    await appendWith(t, next);

    const listed = await t.evidence.keys(t.tenantId);
    expect(listed.unsignedEvents).toBe(0);
    expect(listed.keyWindowGraceSeconds).toBe(900);
    expect(listed.keys).toMatchObject([
      {
        keyId: oldKey.keyId,
        known: true,
        current: false,
        events: 2,
        firstSeq: 1,
        lastSeq: 2,
        retiredAt: t.clock().toISOString(),
      },
      { keyId: newKey.keyId, known: true, current: true, events: 1, firstSeq: 3 },
    ]);
    expect(listed.keys[1]!.publicKeyPem).toContain('BEGIN PUBLIC KEY');
  });

  it('marks the old key retired and keeps it, and refuses a key id reused for another key', async () => {
    const t = await setup();
    const oldKey = await t.signer!.publicKey();
    t.advance(60);
    const newKey = await new LocalEd25519Signer(newSigningKey()).publicKey();
    await t.signingKeys.register(newKey, t.clock());

    const rows = await t.db
      .select()
      .from(signingKeys)
      .orderBy(asc(signingKeys.firstUsedAt));
    expect(rows.map((r) => [r.keyId, r.retiredAt?.toISOString() ?? null])).toEqual([
      [oldKey.keyId, t.clock().toISOString()],
      [newKey.keyId, null],
    ]);
    // Only public keys are stored.
    for (const r of rows) expect(r.publicKeyPem).toMatch(/^-----BEGIN PUBLIC KEY-----/);

    // Rolling back to the old key brings it back into use.
    await t.signingKeys.register(oldKey, t.clock());
    const [back] = await t.db
      .select()
      .from(signingKeys)
      .where(eq(signingKeys.keyId, oldKey.keyId));
    expect(back!.retiredAt).toBeNull();

    // Registering the same key again is harmless. Another key under a known
    // id is refused, so the app does not start.
    await t.signingKeys.register(oldKey, t.clock());
    const impostor = await new LocalEd25519Signer(newSigningKey()).publicKey();
    await expect(
      t.signingKeys.register({ ...impostor, keyId: oldKey.keyId }, t.clock()),
    ).rejects.toThrow(/different public key/);
  });

  it('reports an event signed by a key id it does not know as unknown_key', async () => {
    const t = await setup();
    await t.refund(4_000);
    // A signer that was never registered: no server ever started with it.
    await appendWith(t, new LocalEd25519Signer(newSigningKey()));

    expect(await t.evidence.verify(t.tenantId)).toMatchObject({
      ok: false,
      brokenAtSeq: 3,
      problem: 'unknown_key',
      chain: { ok: true },
      signatures: { signed: 3, invalid: 1, firstInvalidSeq: 3 },
    });
    // The export does not invent a key for it.
    const header = JSON.parse((await t.evidence.exportLines(t.tenantId)).split('\n')[0]!);
    expect(header.key_ids).toHaveLength(2);
    expect(header.keys).toHaveLength(1);
  });
});

describe('key time windows', () => {
  // A server that still holds `signer` appends one event at the current time.
  const appendWith = (t: Setup, signer: LocalEd25519Signer | SwitchableSigner) =>
    t.db.transaction((tx) =>
      new EventLog(signer).append(tx, t.clock(), {
        tenantId: t.tenantId,
        type: 'tenant.kill_switch_changed',
        decisionId: null,
        payload: { on: true, actor: 'on-call', reason: 'window drill' },
      }),
    );

  // Rotates to a new key an hour in, the way a deploy does.
  async function rotated() {
    const signer = new SwitchableSigner();
    const t = await setup({ signer });
    await t.refund(4_000);
    const oldKey = await signer.publicKey();
    t.advance(3600);
    const next = new LocalEd25519Signer(newSigningKey());
    await t.signingKeys.register(await next.publicKey(), t.clock());
    await appendWith(t, next);
    const keys = [
      createPublicKey(oldKey.publicKeyPem),
      createPublicKey((await next.publicKey()).publicKeyPem),
    ];
    return { t, signer, next, oldKey, keys };
  }

  it('refuses an event signed by a retired key after it was retired', async () => {
    const { t, signer, oldKey, keys } = await rotated();
    // A day later, someone with the old private key adds an event.
    t.advance(86_400);
    await appendWith(t, signer);

    expect(await t.evidence.verify(t.tenantId)).toMatchObject({
      ok: false,
      brokenAtSeq: 4,
      problem: 'key_outside_window',
      chain: { ok: true },
      signatures: { signed: 4, invalid: 1, outsideKeyWindow: 1, firstInvalidSeq: 4 },
    });
    // The standalone checker applies the windows the export header states.
    const text = await t.evidence.exportLines(t.tenantId);
    const header = JSON.parse(text.split('\n')[0]!);
    expect(header.key_window_grace_seconds).toBe(900);
    expect(
      header.keys.find((k: { key_id: string }) => k.key_id === oldKey.keyId),
    ).toMatchObject({
      first_used_at: '2026-12-01T10:00:00.000Z',
      retired_at: '2026-12-01T11:00:00.000Z',
    });
    expect(verifyExport(text, keys)).toMatchObject({
      ok: false,
      brokenAtSeq: 4,
      problem: 'key_outside_window',
    });
  });

  it('accepts the retired key for a few minutes after rotation, for a rolling deploy', async () => {
    const { t, signer, keys } = await rotated();
    // An old server still running signs one more event five minutes later.
    t.advance(300);
    await appendWith(t, signer);
    expect(await t.evidence.verify(t.tenantId)).toMatchObject({ ok: true, checked: 4 });
    expect(verifyExport(await t.evidence.exportLines(t.tenantId), keys)).toMatchObject({
      ok: true,
    });
  });

  it('refuses a key for events dated before it was first used', async () => {
    const signer = new SwitchableSigner();
    const t = await setup({ signer });
    t.advance(-86_400);
    // Dated the day before the key existed, and before the events it follows.
    await appendWith(t, signer);
    expect(await t.evidence.verify(t.tenantId)).toMatchObject({
      ok: false,
      brokenAtSeq: 2,
      problem: 'time_out_of_order',
      signatures: { outsideKeyWindow: 1 },
    });
  });

  it("refuses an event backdated into the retired key's window", async () => {
    const { t, signer, keys } = await rotated();
    t.advance(86_400);
    // Dated inside the old key's window, but after a later event.
    const now = t.clock();
    t.advance(-86_400 - 1800);
    await appendWith(t, signer);
    expect(t.clock() < now).toBe(true);

    expect(await t.evidence.verify(t.tenantId)).toMatchObject({
      ok: false,
      brokenAtSeq: 4,
      problem: 'time_out_of_order',
      signatures: { invalid: 0 },
    });
    expect(verifyExport(await t.evidence.exportLines(t.tenantId), keys)).toMatchObject({
      ok: false,
      brokenAtSeq: 4,
      problem: 'time_out_of_order',
    });
  });
});

describe('signer config', () => {
  const base = { DATABASE_URL: 'postgres://x', REDIS_URL: 'redis://x' };

  it('refuses to start in production without signing', () => {
    expect(() => loadEnv({ ...base, NODE_ENV: 'production' })).toThrow(
      /must be "local" or "kms" in production/,
    );
    expect(() =>
      loadEnv({ ...base, NODE_ENV: 'production', EVIDENCE_SIGNER: 'none' }),
    ).toThrow(/EVIDENCE_SIGNER/);
    // A local key is allowed in production (docs/adr/0008).
    expect(
      loadEnv({
        ...base,
        NODE_ENV: 'production',
        EVIDENCE_SIGNER: 'local',
        EVIDENCE_SIGNING_KEY: newSigningKey(),
      }).EVIDENCE_SIGNER,
    ).toBe('local');
    expect(() =>
      loadEnv({ ...base, NODE_ENV: 'production', EVIDENCE_SIGNER: 'local' }),
    ).toThrow(/EVIDENCE_SIGNING_KEY/);
    expect(() =>
      loadEnv({ ...base, NODE_ENV: 'production', EVIDENCE_SIGNER: 'kms' }),
    ).toThrow(/EVIDENCE_KMS_KEY_ID/);
    expect(
      loadEnv({
        ...base,
        NODE_ENV: 'production',
        EVIDENCE_SIGNER: 'kms',
        EVIDENCE_KMS_KEY_ID: 'alias/riskbound-evidence',
      }).EVIDENCE_SIGNER,
    ).toBe('kms');
  });

  it('refuses to start with the KMS signer when no edition provides it', async () => {
    const env = loadEnv({
      ...base,
      EVIDENCE_SIGNER: 'kms',
      EVIDENCE_KMS_KEY_ID: 'alias/riskbound-evidence',
    });
    // Community: KMS signing is Enterprise, so this fails closed at boot
    // instead of signing with something else (docs/adr/0018).
    await expect(createSigner(env)).rejects.toThrow(/needs Riskbound Enterprise/);
    const local = loadEnv({
      ...base,
      EVIDENCE_SIGNER: 'local',
      EVIDENCE_SIGNING_KEY: newSigningKey(),
    });
    expect(await createSigner(local)).toBeInstanceOf(LocalEd25519Signer);
  });

  it('needs a key for the local signer, and only accepts Ed25519', () => {
    expect(() => loadEnv({ ...base, EVIDENCE_SIGNER: 'local' })).toThrow(
      /EVIDENCE_SIGNING_KEY/,
    );
    expect(loadEnv(base).EVIDENCE_SIGNER).toBe('none');

    const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
    expect(() => new LocalEd25519Signer(ec)).toThrow(/Ed25519/);
    const pem = generateKeyPairSync('ed25519')
      .privateKey.export({ type: 'pkcs8', format: 'pem' })
      .toString();
    expect(new LocalEd25519Signer(pem)).toBeInstanceOf(LocalEd25519Signer);
  });
});
