import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { systemClock } from '../src/common/clock';
import { rowsOf } from '../src/db/rows';
import * as schema from '../src/db/schema';
import { runWithTenant } from '../src/db/tenant-scope';
import type { Db } from '../src/db/types';
import { AgentsService } from '../src/modules/agents/agents.service';
import { ApiKeysService } from '../src/modules/auth/api-keys.service';
import { GatewayKeysService } from '../src/modules/auth/gateway-keys.service';
import { DecisionsService } from '../src/modules/decisions/decisions.service';
import { EventLog } from '../src/modules/decisions/event-log';
import { EvidenceService } from '../src/modules/evidence/evidence.service';
import { LocalEd25519Signer } from '../src/modules/evidence/signer';
import { SigningKeyStore } from '../src/modules/evidence/signing-keys';
import { InMemoryRateLimiter } from '../src/modules/limits/rate-limiter';
import { PolicyStore } from '../src/modules/policy/policy.store';
import { TracesService } from '../src/modules/traces/traces.service';
import { newSigningKey, RecordingNotifier, REFUND_POLICY } from './helpers';
import { realPostgres } from './real-postgres';

// The in-process Postgres used by the other tests runs one query at a time,
// so it cannot show lock problems. This file runs against a real server when
// TEST_DATABASE_URL is set (CI sets it), and is skipped otherwise. The
// services connect as riskbound_app through the API's own pool, so
// row-level security and the per-checkout tenant setting are under load too.
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('concurrent decisions on a real Postgres', () => {
  let pg: Awaited<ReturnType<typeof realPostgres>>;
  let db: Db;
  let owner: Db;

  beforeAll(async () => {
    pg = await realPostgres(url!);
    db = pg.app;
    owner = pg.owner;
  });

  afterAll(async () => {
    await pg.end();
  });

  async function tenantWithRefundPolicy() {
    const signer = new LocalEd25519Signer(newSigningKey());
    const eventLog = new EventLog(signer);
    const [tenant] = await owner
      .insert(schema.tenants)
      .values({ name: 'Concurrency test' })
      .returning();
    const tenantId = tenant!.id;
    return runWithTenant(tenantId, () => withTenant(tenantId, signer, eventLog));
  }

  async function withTenant(
    tenantId: string,
    signer: LocalEd25519Signer,
    eventLog: EventLog,
  ) {
    await new AgentsService(db, systemClock, eventLog).register(tenantId, {
      key: 'support-bot',
      name: 'Support bot',
      ratePerMinute: 10_000,
    });
    const policies = new PolicyStore(db, systemClock, eventLog);
    const policy = await policies.create(tenantId, REFUND_POLICY);
    await policies.activate(tenantId, policy.version, 'test');

    const decisions = new DecisionsService({
      db,
      policies,
      limiter: new InMemoryRateLimiter(systemClock),
      notifier: new RecordingNotifier(),
      clock: systemClock,
      approvalTtlSeconds: 900,
      eventLog,
    });
    const signingKeys = new SigningKeyStore(db);
    await signingKeys.register(await signer.publicKey(), systemClock());
    const evidence = new EvidenceService(db, signingKeys, systemClock);
    const agents = new AgentsService(db, systemClock, eventLog);
    const gatewayKeys = new GatewayKeysService(db, systemClock, eventLog);
    const traces = new TracesService(
      db,
      eventLog,
      new InMemoryRateLimiter(systemClock),
      systemClock,
    );
    return { tenantId, decisions, evidence, agents, gatewayKeys, traces };
  }

  it('decides many actions for one tenant at the same moment without deadlocking', async () => {
    const { tenantId, decisions, evidence } = await tenantWithRefundPolicy();
    await runWithTenant(tenantId, async () => {
      const results = await Promise.allSettled(
        Array.from({ length: 40 }, (_, i) =>
          decisions.decide(tenantId, {
            agent: 'support-bot',
            tool: 'refund',
            // A mix of outcomes, so approvals are written too.
            params: { amount_minor: i % 4 === 0 ? 48_000 : 100 + i, currency: 'USD' },
          }),
        ),
      );

      const failures = results
        .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
        .map((r) => String(r.reason));
      expect(failures).toEqual([]);

      // Every decision is in the chain, in order, and the chain verifies.
      const report = await evidence.verify(tenantId);
      expect(report).toMatchObject({ ok: true, checked: 41 });
    });
  });

  // Gateway decisions reference their key, so each insert takes a key-share
  // lock on the api_keys row. Revoking takes NO KEY UPDATE, which does not
  // clash with it (ADR 0012).
  it('revokes a gateway key while its decisions are being made, without deadlocking', async () => {
    const { tenantId, decisions, evidence, gatewayKeys } = await tenantWithRefundPolicy();
    // The bound-agent lookup in verify needs no tenant; the rest runs as
    // the tenant, as a request would.
    await runWithTenant(tenantId, async () => {
      const created = await gatewayKeys.create(tenantId, {
        name: 'gateway',
        agents: ['support-bot'],
      });
      const principal = (await new ApiKeysService(db).verify(created.key))!;

      const results = await Promise.allSettled([
        ...Array.from({ length: 30 }, (_, i) =>
          decisions.decide(
            tenantId,
            {
              agent: 'support-bot',
              tool: 'refund',
              params: { amount_minor: 100 + i, currency: 'USD' },
              via: 'gateway',
            },
            principal,
          ),
        ),
        gatewayKeys.revoke(tenantId, created.id, 'ops'),
      ]);
      expect(
        results
          .filter((r) => r.status === 'rejected')
          .map((r) => String((r as PromiseRejectedResult).reason)),
      ).toEqual([]);
      expect(await new ApiKeysService(db).verify(created.key)).toBeNull();
      // Policy activated, key created, 30 decisions, key revoked.
      expect(await evidence.verify(tenantId)).toMatchObject({ ok: true, checked: 33 });
    });
  });

  it('marks a key used while decisions that reference it are being made', async () => {
    const { tenantId, decisions, gatewayKeys } = await tenantWithRefundPolicy();
    await runWithTenant(tenantId, async () => {
      const created = await gatewayKeys.create(tenantId, {
        name: 'gateway',
        agents: ['support-bot'],
      });
      const principal = (await new ApiKeysService(db).verify(created.key))!;
      // A new service each time, as separate servers would be, so every
      // call writes instead of skipping on the in-process throttle.
      const results = await Promise.allSettled(
        Array.from({ length: 40 }, (_, i) =>
          i % 4 === 0
            ? new ApiKeysService(db).markUsed(principal)
            : decisions.decide(
                tenantId,
                {
                  agent: 'support-bot',
                  tool: 'refund',
                  params: { amount_minor: 100 + i, currency: 'USD' },
                  via: 'gateway',
                },
                principal,
              ),
        ),
      );
      expect(
        results
          .filter((r) => r.status === 'rejected')
          .map((r) => String((r as PromiseRejectedResult).reason)),
      ).toEqual([]);
      const [row] = rowsOf<{ last_used_at: Date | null }>(
        await owner.execute(
          sql`select last_used_at from api_keys where id = ${created.id}`,
        ),
      );
      expect(row!.last_used_at).not.toBeNull();
    });
  });

  it('keeps decisions and their results in one intact chain when they interleave', async () => {
    const { tenantId, decisions, evidence } = await tenantWithRefundPolicy();
    await runWithTenant(tenantId, async () => {
      const first = await Promise.all(
        Array.from({ length: 10 }, () =>
          decisions.decide(tenantId, {
            agent: 'support-bot',
            tool: 'refund',
            params: { amount_minor: 500, currency: 'USD' },
          }),
        ),
      );

      // Results for the first batch race with a second batch of decisions.
      const results = await Promise.allSettled([
        ...first.map((d) =>
          decisions.reportResult(tenantId, d.id, { status: 'executed' }),
        ),
        ...Array.from({ length: 10 }, () =>
          decisions.decide(tenantId, {
            agent: 'support-bot',
            tool: 'refund',
            params: { amount_minor: 600, currency: 'USD' },
          }),
        ),
      ]);

      expect(
        results
          .filter((r) => r.status === 'rejected')
          .map((r) => String((r as PromiseRejectedResult).reason)),
      ).toEqual([]);
      expect(await evidence.verify(tenantId)).toMatchObject({ ok: true, checked: 31 });
    });
  });

  it('lets stop controls run while decisions are being made', async () => {
    const { tenantId, decisions, evidence, agents } = await tenantWithRefundPolicy();
    await runWithTenant(tenantId, async () => {
      await agents.register(tenantId, { key: 'billing-bot', name: 'Billing bot' });

      const decide = () =>
        decisions.decide(tenantId, {
          agent: 'support-bot',
          tool: 'refund',
          params: { amount_minor: 200, currency: 'USD' },
        });
      const results = await Promise.allSettled([
        ...Array.from({ length: 15 }, decide),
        agents.setKillSwitch(tenantId, true, 'on-call', 'drill'),
        agents.setStatus(tenantId, 'billing-bot', 'paused', 'on-call'),
        ...Array.from({ length: 15 }, decide),
        agents.setKillSwitch(tenantId, false, 'on-call'),
        agents.setStatus(tenantId, 'billing-bot', 'active', 'on-call'),
      ]);

      expect(
        results
          .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
          .map((r) => String(r.reason)),
      ).toEqual([]);
      // 30 decisions, 4 stop-control changes, plus the policy and the extra agent.
      const report = await evidence.verify(tenantId);
      expect(report.ok).toBe(true);
      expect(report.checked).toBe(1 + 30 + 4);
    });
  });

  // Closing a run locks the run row and then appends to the evidence log,
  // which locks the tenant row that decisions also wait on (ADR 0029).
  it('writes and closes runs while their decisions are being made, without deadlocking', async () => {
    const { tenantId, decisions, evidence, traces } = await tenantWithRefundPolicy();
    const caller = { tenantId, keyId: randomUUID(), role: 'agent' as const, agents: [] };
    await runWithTenant(tenantId, async () => {
      const runIds = Array.from({ length: 6 }, () => randomUUID());
      const step = (n: number) => ({
        id: n.toString(16).padStart(16, '0'),
        seq: n,
        kind: 'tool' as const,
        name: 'refund',
        status: 'ok' as const,
        startedAt: new Date(),
        endedAt: new Date(),
      });
      const work = runIds.flatMap((id, r) => {
        const run = { id, agent: 'support-bot', startedAt: new Date() };
        return [
          // Five writers of the same run, with one step in common.
          ...Array.from({ length: 5 }, (_, w) =>
            traces.ingest(tenantId, { run, steps: [step(1), step(10 + w)] }, caller),
          ),
          ...Array.from({ length: 4 }, (_, d) =>
            decisions.decide(tenantId, {
              agent: 'support-bot',
              tool: 'refund',
              params: { amount_minor: 100 + r * 10 + d, currency: 'USD' },
              runId: id,
            }),
          ),
          // Two callers close it at the same moment.
          traces.end(tenantId, id, 'ok', caller),
          traces.end(tenantId, id, 'ok', caller),
        ];
      });
      const results = await Promise.allSettled(work);
      const failures = results
        .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
        .map((r) => String(r.reason))
        // A close can win the race with the first write of its run.
        .filter((reason) => !reason.includes('run not found'));
      expect(failures).toEqual([]);

      for (const id of runIds) {
        await traces.end(tenantId, id, 'ok', caller);
        expect(await traces.verify(tenantId, id)).toMatchObject({
          sealed: true,
          ok: true,
        });
      }
      const closed = rowsOf<{ n: number }>(
        await db.execute(
          sql`select count(*)::int as n from events where type = 'run.closed'`,
        ),
      );
      // One seal for each run, never two.
      expect(closed[0]!.n).toBe(runIds.length);
      expect((await evidence.verify(tenantId)).ok).toBe(true);
    });
  });

  it('registers signing keys from servers starting at the same moment', async () => {
    const store = new SigningKeyStore(db);
    const keys = await Promise.all(
      Array.from({ length: 8 }, () =>
        new LocalEd25519Signer(newSigningKey()).publicKey(),
      ),
    );
    // Each key twice, as two servers with the same key would.
    await Promise.all([...keys, ...keys].map((k) => store.register(k, systemClock())));
    const found = await store.find(keys.map((k) => k.keyId));
    expect(found.map((k) => k.keyId).sort()).toEqual(keys.map((k) => k.keyId).sort());
  });

  it('keeps two tenants apart while their requests share the pool', async () => {
    const one = await tenantWithRefundPolicy();
    const two = await tenantWithRefundPolicy();
    // Interleaved, so connections pass back and forth between the tenants.
    const work = Array.from({ length: 40 }, (_, i) => {
      const t = i % 2 === 0 ? one : two;
      return runWithTenant(t.tenantId, async () => {
        await t.decisions.decide(t.tenantId, {
          agent: 'support-bot',
          tool: 'refund',
          params: { amount_minor: 100 + i, currency: 'USD' },
        });
        // A query with no tenant filter, on whatever connection comes next.
        return rowsOf<{ tenant_id: string }>(
          await db.execute(sql`select distinct tenant_id from decisions`),
        ).map((r) => r.tenant_id);
      });
    });
    const seen = await Promise.all(work);
    seen.forEach((ids, i) => {
      expect(ids).toEqual([i % 2 === 0 ? one.tenantId : two.tenantId]);
    });
    // And with no tenant at all, nothing.
    expect(rowsOf(await db.execute(sql`select 1 from decisions limit 1`))).toEqual([]);
    for (const t of [one, two]) {
      await runWithTenant(t.tenantId, async () => {
        expect(await t.evidence.verify(t.tenantId)).toMatchObject({
          ok: true,
          checked: 21,
        });
      });
    }
  });
});
