import { createPrivateKey, createPublicKey } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { verifyExport } from '../scripts/verify-evidence';
import {
  Api,
  ApiError,
  retireTenant,
  seedShowcase,
  TenantNotEmptyError,
  type ShowcaseReport,
} from '../scripts/seed-showcase';
import { createTenant, TenantExistsError } from '../src/db/create-tenant';
import { tenants } from '../src/db/schema';
import { httpCall, useApi } from './api-harness';

// The showcase seed (scripts/seed-showcase.ts) against the whole API over
// HTTP, Community edition. Approvals run out after 8 seconds here, so the
// expired ones do not take 15 minutes. The Enterprise run, with Insure, is
// in ee/test/seed-showcase.spec.ts.

const POLICIES = path.resolve(__dirname, '../policies');

const h = useApi({ edition: () => null, env: { APPROVAL_TTL_SECONDS: 8 } });

let report: ShowcaseReport;
let adminKey: string;

beforeAll(async () => {
  const made = await createTenant(h.db, 'Demo Retail Co');
  adminKey = made.adminKey;
  report = await seedShowcase({
    apiUrl: h.baseUrl,
    adminKey,
    policiesDir: POLICIES,
    quick: true,
    log: () => undefined,
  });
}, 180_000);

describe('seed-showcase', () => {
  it('tells the story with all four outcomes', () => {
    expect(report.tenantName).toBe('Demo Retail Co');
    expect(report.decisions).toBeGreaterThan(150);
    for (const outcome of ['allow', 'ask_human', 'dry_run', 'block']) {
      expect(report.outcomes[outcome]).toBeGreaterThan(0);
    }
    // Most actions go through. Blocks are the exception.
    expect(report.outcomes.allow!).toBeGreaterThan(report.outcomes.block!);
    expect(report.policyVersions).toBe(3);
  });

  it('answers approvals by name, and lets some run out of time', async () => {
    expect(report.approvals.approved).toBeGreaterThan(0);
    expect(report.approvals.rejected).toBeGreaterThan(0);
    expect(report.approvals.expired).toBeGreaterThanOrEqual(5);

    const decisions = await httpCall(h.baseUrl, 'GET', '/v1/decisions?limit=200', {
      key: adminKey,
    });
    const statuses = new Set(decisions.body.map((d: { status: string }) => d.status));
    expect([...statuses]).toEqual(
      expect.arrayContaining(['executed', 'failed', 'rejected', 'blocked', 'dry_run']),
    );
  });

  it('reports results, executed and failed', () => {
    expect(report.results.executed).toBeGreaterThan(50);
    expect(report.results.failed).toBeGreaterThan(0);
  });

  it('blocks for every kind of reason', () => {
    for (const reason of [
      'kill_switch',
      'agent_paused',
      'spend_cap',
      'rate_limited',
      'unknown_agent',
      'policy_error',
      'no_matching_policy',
      'records-protected-tables',
      'ops-runner-no-deletes',
      'refund-hard-cap',
    ]) {
      expect(report.blockReasons[reason], reason).toBeGreaterThan(0);
    }
  });

  it('leaves the kill switch off and every agent active', async () => {
    const tenant = await httpCall(h.baseUrl, 'GET', '/v1/tenant', { key: adminKey });
    expect(tenant.body.killSwitch).toBe(false);
    const agents = await httpCall(h.baseUrl, 'GET', '/v1/agents', { key: adminKey });
    expect(agents.body.map((a: { status: string }) => a.status)).toEqual([
      'active',
      'active',
      'active',
      'active',
    ]);
  });

  it('gives Watch an inventory, scores and failure groups', async () => {
    expect(report.scores['support-bot']).toEqual(expect.any(Number));
    expect(report.failureGroups).toBeGreaterThan(8);

    const inventory = await httpCall(h.baseUrl, 'GET', '/v1/watch/inventory', {
      key: adminKey,
    });
    const keys = inventory.body.map((a: { key: string }) => a.key);
    // pricing-bot was never registered: Watch lists it as seen.
    expect(keys).toEqual(
      expect.arrayContaining(['support-bot', 'ops-runner', 'pricing-bot']),
    );

    const saved = await httpCall(
      h.baseUrl,
      'GET',
      '/v1/watch/agents/support-bot/scores',
      {
        key: adminKey,
      },
    );
    expect(saved.body.length).toBe(1);
  });

  it('gives every standards pack evidence', async () => {
    for (const [id, counts] of Object.entries(report.standards)) {
      expect(counts.backed! + counts.partly_backed!, id).toBeGreaterThan(0);
      expect(counts.failing, id).toBe(0);
    }
    // Every control is in use, except sealing, which Community does not have.
    const nist = await httpCall(
      h.baseUrl,
      'GET',
      '/v1/standards/nist-ai-rmf?window_days=30',
      {
        key: adminKey,
      },
    );
    const idle = nist.body.controls
      .filter((c: { status: string }) => c.status !== 'in_use')
      .map((c: { control: string }) => c.control);
    expect(idle.filter((c: string) => c !== 'evidence-sealing')).toEqual([]);
  });

  it('writes evidence that the standalone verifier accepts', async () => {
    expect(report.evidence.ok).toBe(true);
    expect(report.evidence.signed).toBe(report.evidence.events);

    const res = await fetch(`${h.baseUrl}/v1/events/export`, {
      headers: { authorization: `Bearer ${adminKey}` },
    });
    const text = await res.text();
    const publicKey = createPublicKey(
      createPrivateKey({
        key: Buffer.from(h.env.EVIDENCE_SIGNING_KEY!, 'base64'),
        format: 'der',
        type: 'pkcs8',
      }),
    );
    const result = verifyExport(text, [publicKey], { requireSigned: true });
    expect(result.ok).toBe(true);
    expect(result.checked).toBe(report.evidence.events);
  });

  it('refuses to seed a tenant twice', async () => {
    await expect(
      seedShowcase({ apiUrl: h.baseUrl, adminKey, policiesDir: POLICIES, quick: true }),
    ).rejects.toBeInstanceOf(TenantNotEmptyError);
    await expect(createTenant(h.db, 'demo retail co')).rejects.toBeInstanceOf(
      TenantExistsError,
    );
  });

  it('resets by retiring the old tenant, deleting nothing', async () => {
    const before = await httpCall(h.baseUrl, 'GET', '/v1/events/verify', {
      key: adminKey,
    });
    const retired = await retireTenant(
      h.baseUrl,
      adminKey,
      'Demo Retail Co',
      async (tenantId, name) => {
        await h.db.update(tenants).set({ name }).where(eq(tenants.id, tenantId));
      },
      new Date('2026-12-02T10:00:00Z'),
    );
    expect(retired).toBe('Demo Retail Co (retired 2026-12-02T10:00Z)');

    // Its agent and gateway keys no longer work. The admin key still reads
    // the old tenant, and the name is free again.
    const keys = await httpCall(h.baseUrl, 'GET', '/v1/keys', { key: adminKey });
    const live = keys.body.filter((k: { revokedAt: string | null }) => !k.revokedAt);
    expect(live.map((k: { role: string }) => k.role)).toEqual(['admin']);
    const verify = await httpCall(h.baseUrl, 'GET', '/v1/events/verify', {
      key: adminKey,
    });
    expect(verify.body.ok).toBe(true);
    const [old] = await h.db.select().from(tenants).where(eq(tenants.name, retired));
    expect(old!.killSwitch).toBe(true);
    await expect(createTenant(h.db, 'Demo Retail Co')).resolves.toMatchObject({
      adminKey: expect.any(String),
    });
    expect(before.body.ok).toBe(true);
  });
});

// A slow link drops requests. The client sends them again, and a write
// that went through the first time is not an error.
describe('the seed client over a flaky link', () => {
  const serve = async (answer: (n: number) => number | 'drop') => {
    let n = 0;
    const server = createServer((req, res) => {
      const a = answer(++n);
      if (a === 'drop') return req.socket.destroy();
      res.writeHead(a, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ n }));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return { url, close: () => new Promise((r) => server.close(r)), calls: () => n };
  };
  const noWait = async () => undefined;

  it('sends a dropped request again', async () => {
    const s = await serve((n) => (n < 3 ? 'drop' : 200));
    const api = new Api(s.url, noWait);
    await expect(api.call('k', 'GET', '/x')).resolves.toEqual({ n: 3 });
    await s.close();
  });

  it('takes a 409 after a dropped write as done', async () => {
    const s = await serve((n) => (n === 1 ? 502 : 409));
    const api = new Api(s.url, noWait);
    await expect(api.call('k', 'POST', '/x', {})).resolves.toBeNull();
    await s.close();
  });

  it('does not hide a 409 on the first try', async () => {
    const s = await serve(() => 409);
    const api = new Api(s.url, noWait);
    await expect(api.call('k', 'POST', '/x', {})).rejects.toBeInstanceOf(ApiError);
    expect(s.calls()).toBe(1);
    await s.close();
  });

  it('gives up after six tries', async () => {
    const s = await serve(() => 'drop');
    const api = new Api(s.url, noWait);
    await expect(api.call('k', 'GET', '/x')).rejects.toThrow();
    expect(s.calls()).toBe(6);
    await s.close();
  });
});
