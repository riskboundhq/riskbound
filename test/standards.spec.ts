import {
  createHash,
  createPublicKey,
  generateKeyPairSync,
  randomUUID,
} from 'node:crypto';
import { canonicalJson, verifyPack } from '../scripts/verify-standards-pack';
import { EvidenceUnavailableError, NotFoundError } from '../src/common/errors';
import { eq } from 'drizzle-orm';
import * as schema from '../src/db/schema';
import { CONTROLS } from '../src/modules/standards/controls';
import { EvidenceCollector } from '../src/modules/standards/evidence-collector';
import { FRAMEWORKS } from '../src/modules/standards/frameworks';
import { itemEvidenceStatus, type SignedPack } from '../src/modules/standards/pack';
import { StandardsService } from '../src/modules/standards/standards.service';
import { InMemoryRateLimiter } from '../src/modules/limits/rate-limiter';
import { TracesService } from '../src/modules/traces/traces.service';
import { CONTROL_IDS } from '../src/modules/standards/types';
import { runWithTenant } from '../src/db/tenant-scope';
import { REFUND_POLICY, setup, type SwitchableSigner } from './helpers';

type Setup = Awaited<ReturnType<typeof setup>>;

const standardsFor = (t: Setup) =>
  new StandardsService(new EvidenceCollector(t.db, t.evidence), t.signer, t.clock);

// What a reader of the downloaded file gets: the pack after JSON.
const asFile = (signed: SignedPack) => JSON.stringify(signed, null, 2);

const escapeHtml = (text: string) =>
  text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const keyOf = async (t: Setup) =>
  createPublicKey((await t.signer!.publicKey()).publicKeyPem);

describe('mapping integrity', () => {
  it('names only controls that exist, and every control has a reader', () => {
    expect(Object.keys(CONTROLS).sort()).toEqual([...CONTROL_IDS].sort());
    for (const id of CONTROL_IDS) expect(CONTROLS[id].id).toBe(id);
    for (const f of FRAMEWORKS) {
      for (const item of f.items) {
        for (const c of item.controls) {
          expect(CONTROL_IDS, `${f.id}/${item.id} names ${c}`).toContain(c);
        }
      }
    }
  });

  it('uses every control somewhere, so none is dead', () => {
    const used = new Set(FRAMEWORKS.flatMap((f) => f.items.flatMap((i) => i.controls)));
    expect([...CONTROL_IDS].filter((c) => !used.has(c))).toEqual([]);
  });

  it('has unique framework ids, item ids and refs', () => {
    const ids = FRAMEWORKS.map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const f of FRAMEWORKS) {
      const itemIds = f.items.map((i) => i.id);
      expect(new Set(itemIds).size, f.id).toBe(itemIds.length);
      for (const id of itemIds) expect(id).toMatch(/^[a-z0-9-]+$/);
      const refs = f.items.flatMap((i) => (i.ref ? [i.ref] : []));
      expect(new Set(refs).size, f.id).toBe(refs.length);
      expect(f.catalogVersion).toMatch(/^\d+\.\d+\.\d+$/);
      expect(f.items.length).toBeGreaterThan(0);
    }
  });

  it('keeps coverage honest: controls back every claim, and gaps are stated', () => {
    for (const f of FRAMEWORKS) {
      for (const item of f.items) {
        const where = `${f.id}/${item.id}`;
        expect(new Set(item.controls).size, where).toBe(item.controls.length);
        expect(item.why.trim(), where).not.toBe('');
        if (item.coverage === 'none') expect(item.controls, where).toEqual([]);
        else expect(item.controls.length, where).toBeGreaterThan(0);
        if (item.coverage !== 'full') expect(item.gaps?.trim(), where).toBeTruthy();
        if (item.unsure !== null) expect(item.unsure.trim(), where).not.toBe('');
      }
    }
  });

  it('claims full coverage rarely', () => {
    const items = FRAMEWORKS.flatMap((f) => f.items);
    const full = items.filter((i) => i.coverage === 'full').length;
    expect(full / items.length).toBeLessThan(0.1);
  });

  it('writes no em-dash in any catalog or control text', () => {
    const text = JSON.stringify({ FRAMEWORKS, CONTROLS });
    expect(text).not.toContain('—');
  });

  it("derives an item's evidence status from its controls", () => {
    expect(itemEvidenceStatus('none', [])).toBe('not_applicable');
    expect(itemEvidenceStatus('partial', ['in_use', 'failing'])).toBe('failing');
    expect(itemEvidenceStatus('partial', ['in_use', 'in_use'])).toBe('backed');
    expect(itemEvidenceStatus('partial', ['in_use', 'off'])).toBe('partly_backed');
    expect(itemEvidenceStatus('full', ['off', 'no_activity'])).toBe('no_activity');
  });
});

describe('evidence per item', () => {
  async function busyTenant() {
    const t = await setup();
    await t.refund(4_000); // allow
    const big = await t.refund(30_000); // ask_human
    await t.approvals.resolve(t.tenantId, big.approval!.id, {
      approve: true,
      resolvedBy: 'dana',
    });
    await t.decisions.reportResult(t.tenantId, big.id, {
      status: 'failed',
      detail: 'card 4242',
    });
    await t.refund(60_000, { customer_email: 'x@example.com' }); // block by policy
    await t.agents.setKillSwitch(t.tenantId, true, 'on-call', 'drill');
    await t.refund(1_000); // block: kill switch
    // The kill switch raised an alert, which is one more event on the record
    // (docs/adr/0042).
    await t.alerts.settled();
    return t;
  }

  it('lists frameworks with coverage counts', async () => {
    const t = await setup();
    const list = standardsFor(t).list();
    expect(list.frameworks.map((f) => f.id)).toEqual([
      'nist-ai-rmf',
      'iso-42001',
      'eu-ai-act',
      'owasp-agentic',
      'mitre-atlas',
      'aiuc-1',
    ]);
    for (const f of list.frameworks) {
      expect(f.coverage.full + f.coverage.partial + f.coverage.none).toBe(f.items);
    }
    expect(list.disclaimer).toMatch(/not a certification/);
  });

  it("collects counts and samples from the tenant's records", async () => {
    const t = await busyTenant();
    const report = await standardsFor(t).report(t.tenantId, 'eu-ai-act', 30);
    const control = (id: string) => report.controls.find((c) => c.control === id)!;

    expect(report.window.days).toBe(30);
    expect(report.evidenceLog).toMatchObject({
      ok: true,
      chainOk: true,
      fullySigned: true,
    });
    expect(report.evidenceLog.headSeq).toBe(report.evidenceLog.checked);

    const approval = control('human-approval');
    expect(approval.status).toBe('in_use');
    expect(approval.figures).toContainEqual({ label: 'Approved', value: 1 });
    expect(approval.samples[0]!.fields).toMatchObject({
      status: 'approved',
      resolved_by: 'dana',
    });

    const stop = control('kill-switch');
    expect(stop.status).toBe('in_use');
    expect(stop.figures).toContainEqual({ label: 'Kill switch on now', value: true });
    expect(stop.figures).toContainEqual({ label: 'Blocked while stopped', value: 1 });

    expect(control('decision-log').status).toBe('in_use');
    expect(control('signed-evidence').status).toBe('in_use');
    // Sealing is Enterprise, so the Community setup has none.
    expect(control('evidence-sealing').status).toBe('off');

    const art14 = report.items.find((i) => i.id === 'art-14-4-e')!;
    expect(art14.evidenceStatus).toBe('backed');
    expect(report.items.find((i) => i.id === 'art-73')!.evidenceStatus).toBe(
      'not_applicable',
    );
    expect(report.summary.items).toBe(report.items.length);
  });

  it('keeps params and free text out of samples', async () => {
    const t = await busyTenant();
    const report = await standardsFor(t).report(t.tenantId, 'owasp-agentic', 30);
    const text = JSON.stringify(report);
    expect(text).not.toContain('x@example.com');
    expect(text).not.toContain('card 4242');
    expect(text).not.toContain('amount_minor');
  });

  it("reads only the caller's tenant", async () => {
    const t = await busyTenant();
    const [other] = await t.db
      .insert(schema.tenants)
      .values({ name: 'Other' })
      .returning();
    // As requests with the other tenant's key would (row-level security).
    for (let i = 0; i < 3; i++) {
      await runWithTenant(other!.id, () =>
        t.decisions.decide(other!.id, {
          agent: 'stranger',
          tool: 'refund',
          params: {},
        }),
      );
    }
    const report = await standardsFor(t).report(t.tenantId, 'nist-ai-rmf', 30);
    const registry = report.controls.find((c) => c.control === 'agent-registry')!;
    expect(registry.figures).toContainEqual({
      label: 'Blocked: unknown agent',
      value: 0,
    });
    const log = report.controls.find((c) => c.control === 'decision-log')!;
    expect(log.figures).toContainEqual({ label: 'Events in the window', value: 9 });
  });

  it('leaves out events before the window', async () => {
    const t = await busyTenant();
    t.advance(10 * 24 * 60 * 60);
    const report = await standardsFor(t).report(t.tenantId, 'nist-ai-rmf', 5);
    const log = report.controls.find((c) => c.control === 'decision-log')!;
    expect(log.status).toBe('no_activity');
    expect(log.figures).toContainEqual({ label: 'Events in the window', value: 0 });
    // The chain is still checked over the whole log.
    expect(report.evidenceLog.checked).toBe(9);
  });

  it('answers not found for a framework it does not map', async () => {
    const t = await setup();
    await expect(standardsFor(t).report(t.tenantId, 'soc-2', 30)).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it('reports content screening, and says when no rule reads it', async () => {
    const t = await setup({ withPolicy: false });
    const policy = await t.policies.create(
      t.tenantId,
      `${REFUND_POLICY}
@id("no-secrets-leave")
forbid (principal, action, resource)
when { context.screening.secrets };
`,
    );
    await t.policies.activate(t.tenantId, policy.version, 'test');
    await t.refund(4_000);
    await t.refund(4_000, { note: `ghp_${'a'.repeat(36)}` });
    await t.refund(4_000, { customer_email: 'x@example.com', secret_note: 'none' });

    const screening = async (who: Setup) =>
      (await standardsFor(who).report(who.tenantId, 'owasp-agentic', 30)).controls.find(
        (c) => c.control === 'content-screening',
      )!;
    const on = await screening(t);
    expect(on.status).toBe('in_use');
    expect(Object.fromEntries(on.figures.map((f) => [f.label, f.value]))).toMatchObject({
      'Decisions screened': 3,
      'With any finding': 2,
      'With a secret': 1,
      'With personal data': 1,
      'With injected wording': 0,
      'Live policy reads screening': true,
    });

    // The plain refund policy has no rule that reads screening.
    const plain = await setup();
    await plain.refund(4_000);
    const off = await screening(plain);
    expect(off.status).toBe('off');
    expect(off.summary).toMatch(/change no outcome/);
  });
});

describe('traces as evidence', () => {
  it('counts runs and steps, and says who recorded them', async () => {
    const t = await setup();
    const traces = new TracesService(
      t.appDb,
      t.eventLog,
      new InMemoryRateLimiter(t.clock),
      t.clock,
    );
    const step = (id: string, seq: number) => ({
      id,
      seq,
      kind: 'tool' as const,
      name: 'refund',
      status: 'ok' as const,
      startedAt: t.clock(),
      endedAt: t.clock(),
    });
    const control = async (framework = 'eu-ai-act') =>
      (await standardsFor(t).report(t.tenantId, framework, 30)).controls.find(
        (c) => c.control === 'run-traces',
      )!;

    expect((await control()).status).toBe('no_activity');

    // One run an agent reports and closes, with a decision made in it.
    const reported = randomUUID();
    const agent = {
      tenantId: t.tenantId,
      keyId: randomUUID(),
      role: 'agent' as const,
      agents: [],
    };
    await traces.ingest(
      t.tenantId,
      {
        run: { id: reported, agent: 'support-bot', startedAt: t.clock() },
        steps: [step('00000000000000a1', 1), step('00000000000000a2', 2)],
      },
      agent,
    );
    await t.decisions.decide(t.tenantId, {
      agent: 'support-bot',
      tool: 'refund',
      params: { amount_minor: 4_000, currency: 'USD' },
      runId: reported,
    });
    await t.refund(4_000);
    await traces.end(t.tenantId, reported, 'ok', agent);
    // One the gateway records, still open.
    const { principal } = await t.gatewayCaller(['support-bot']);
    await traces.ingest(
      t.tenantId,
      {
        run: { id: randomUUID(), agent: 'support-bot', startedAt: t.clock() },
        steps: [step('00000000000000b1', 1)],
      },
      principal,
    );

    const on = await control();
    expect(on.status).toBe('in_use');
    expect(Object.fromEntries(on.figures.map((f) => [f.label, f.value]))).toEqual({
      'Runs started': 2,
      'Runs sealed': 1,
      'Steps recorded': 3,
      'Steps recorded by the gateway': 1,
      'Steps reported by agents': 2,
      'Decisions that name their run': 1,
      'Text of traces is kept': false,
    });
    expect(on.summary).toContain('33% of the steps were recorded by the gateway');
    expect(on.summary).toContain('50% of decisions name their run');

    // It backs the record-keeping items, which stay partial.
    const report = await standardsFor(t).report(t.tenantId, 'eu-ai-act', 30);
    const article12 = report.items.find((i) => i.id === 'art-12')!;
    expect(article12.controls).toContain('run-traces');
    expect(article12.coverage).toBe('partial');
    // The six-month retention items do not lean on traces, whose steps are
    // deleted sooner.
    for (const id of ['art-19', 'art-26-6']) {
      expect(report.items.find((i) => i.id === id)!.controls).not.toContain('run-traces');
    }
    expect((await control('iso-42001')).status).toBe('in_use');
    expect((await control('aiuc-1')).status).toBe('in_use');
  });
});

describe('the report as a document', () => {
  it('is one self-contained HTML file that carries the pack digest', async () => {
    const t = await setup();
    await t.refund(4_000);
    const service = standardsFor(t);
    const doc = await service.exportDocument(t.tenantId, 'eu-ai-act', 90);

    expect(doc.frameworkId).toBe('eu-ai-act');
    expect(doc.html).toMatch(/^<!doctype html>/);
    expect(doc.html).toContain('Evidence report');
    expect(doc.html).toContain('not a certification');
    expect(doc.html).toContain('Integrity of the records');
    // Nothing is fetched and nothing runs.
    expect(doc.html).not.toMatch(/<script|<img|<link|<iframe|url\(|@import|\son[a-z]+=/i);
    expect(doc.html).not.toMatch(/(src|href)=/i);

    // Every item and control of the pack is in the document.
    const signed = await service.exportPack(t.tenantId, 'eu-ai-act', 90);
    for (const item of signed.pack.items) {
      expect(doc.html).toContain(escapeHtml(item.title));
    }
    for (const control of signed.pack.controls) {
      expect(doc.html).toContain(escapeHtml(control.name));
    }
    expect(doc.html).toMatch(/SHA-256 of the pack<\/td><td class="mono">[0-9a-f]{64}</);
  });

  it('escapes what comes from the organisation and its records', async () => {
    const t = await setup();
    await t.db
      .update(schema.tenants)
      .set({ name: '<img src=x onerror=alert(1)> & "Co"' })
      .where(eq(schema.tenants.id, t.tenantId));
    await t.decisions.decide(t.tenantId, {
      agent: '<script>alert(1)</script>',
      tool: 'refund',
      params: { amount_minor: 100 },
    });
    const { html } = await standardsFor(t).exportDocument(
      t.tenantId,
      'owasp-agentic',
      90,
    );

    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt; &amp; &quot;Co&quot;');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<script');
  });

  it('says so plainly when the server signs nothing', async () => {
    const t = await setup();
    const unsigned = new StandardsService(
      new EvidenceCollector(t.db, t.evidence),
      null,
      t.clock,
    );
    const { html } = await unsigned.exportDocument(t.tenantId, 'nist-ai-rmf', 30);
    expect(html).toContain('not backed by a signed pack');
    expect(html).not.toContain('SHA-256 of the pack');
  });

  it('is not handed out when signing fails, and not for an unknown framework', async () => {
    const t = await setup();
    await expect(
      standardsFor(t).exportDocument(t.tenantId, 'no-such-framework', 90),
    ).rejects.toBeInstanceOf(NotFoundError);
    (t.signer as SwitchableSigner).failing = true;
    await expect(
      standardsFor(t).exportDocument(t.tenantId, 'eu-ai-act', 90),
    ).rejects.toBeInstanceOf(EvidenceUnavailableError);
  });
});

describe('signed export', () => {
  it('signs the pack so the standalone checker accepts it', async () => {
    const t = await setup();
    await t.refund(4_000);
    const signed = await standardsFor(t).exportPack(t.tenantId, 'mitre-atlas', 90);
    expect(signed.signature).toMatchObject({
      algorithm: 'ed25519',
      keyId: (await t.signer!.publicKey()).keyId,
    });
    const result = verifyPack(asFile(signed), [await keyOf(t)], {
      evidence: await t.evidence.exportLines(t.tenantId),
    });
    expect(result).toMatchObject({
      ok: true,
      problem: null,
      framework: 'mitre-atlas',
      evidenceChecked: true,
      headSeq: signed.pack.evidenceLog.headSeq,
    });
  });

  it('fails a pack changed after signing', async () => {
    const t = await setup();
    const signed = await standardsFor(t).exportPack(t.tenantId, 'aiuc-1', 90);
    const edited = JSON.parse(asFile(signed)) as SignedPack;
    edited.pack.items[0]!.coverage = 'full';
    expect(verifyPack(JSON.stringify(edited), [await keyOf(t)])).toMatchObject({
      ok: false,
      problem: 'digest_mismatch',
    });

    // Recomputing the digest does not help without the private key.
    edited.signature!.digestSha256 = createHash('sha256')
      .update(canonicalJson(edited.pack))
      .digest('hex');
    expect(verifyPack(JSON.stringify(edited), [await keyOf(t)])).toMatchObject({
      ok: false,
      problem: 'bad_signature',
    });
  });

  it('fails with a key that did not sign it', async () => {
    const t = await setup();
    const signed = await standardsFor(t).exportPack(t.tenantId, 'nist-ai-rmf', 90);
    const other = generateKeyPairSync('ed25519').publicKey;
    expect(verifyPack(asFile(signed), [other])).toMatchObject({
      ok: false,
      problem: 'bad_signature',
    });
  });

  it('fails when the head event is not in the export given', async () => {
    const t = await setup();
    const signed = await standardsFor(t).exportPack(t.tenantId, 'nist-ai-rmf', 90);
    const other = await setup();
    await other.refund(1_000);
    const result = verifyPack(asFile(signed), [await keyOf(t)], {
      evidence: await other.evidence.exportLines(other.tenantId),
    });
    expect(result).toMatchObject({ ok: false, problem: 'tenant_mismatch' });

    // An export taken before the pack does not hold the pack's head event.
    const earlier = await t.evidence.exportLines(t.tenantId);
    await t.refund(1_000);
    const later = await standardsFor(t).exportPack(t.tenantId, 'nist-ai-rmf', 90);
    expect(
      verifyPack(asFile(later), [await keyOf(t)], { evidence: earlier }),
    ).toMatchObject({
      ok: false,
      problem: 'head_not_in_export',
    });
  });

  it('hands out an unsigned pack only when the server signs nothing, and says so', async () => {
    const t = await setup({ signer: null });
    const signed = await standardsFor(t).exportPack(t.tenantId, 'eu-ai-act', 90);
    expect(signed.signature).toBeNull();
    const key = generateKeyPairSync('ed25519').publicKey;
    expect(verifyPack(asFile(signed), [key])).toMatchObject({
      ok: false,
      problem: 'unsigned',
    });
  });

  it('refuses to hand out a pack when signing fails', async () => {
    const t = await setup();
    (t.signer as SwitchableSigner).failing = true;
    await expect(
      standardsFor(t).exportPack(t.tenantId, 'eu-ai-act', 90),
    ).rejects.toBeInstanceOf(EvidenceUnavailableError);
  });
});
