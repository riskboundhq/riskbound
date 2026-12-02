import { systemClock } from '../../src/common/clock';
import * as schema from '../../src/db/schema';
import { runWithTenant } from '../../src/db/tenant-scope';
import type { Db } from '../../src/db/types';
import { AgentsService } from '../../src/modules/agents/agents.service';
import { DecisionsService } from '../../src/modules/decisions/decisions.service';
import { EventLog } from '../../src/modules/decisions/event-log';
import { EvidenceService } from '../../src/modules/evidence/evidence.service';
import { LocalEd25519Signer } from '../../src/modules/evidence/signer';
import { SigningKeyStore } from '../../src/modules/evidence/signing-keys';
import { InMemoryRateLimiter } from '../../src/modules/limits/rate-limiter';
import { PolicyStore } from '../../src/modules/policy/policy.store';
import { newSigningKey, RecordingNotifier, REFUND_POLICY } from '../../test/helpers';
import { realPostgres } from '../../test/real-postgres';
import { SealServiceSealing } from '../src/sealing/evidence-sealing';
import { InMemorySealStore } from '../src/sealing/seal-store';
import { SealService } from '../src/sealing/seal.service';

// Sealing under load, on a real Postgres. The Enterprise half of
// test/concurrency.pg.spec.ts: runs when TEST_DATABASE_URL is set.
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('concurrent sealing on a real Postgres', () => {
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
      .values({ name: 'Sealing concurrency test' })
      .returning();
    const tenantId = tenant!.id;
    return runWithTenant(tenantId, async () => {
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
      const sealStore = new InMemorySealStore();
      // Two servers sealing the same tenant, into one bucket.
      const sealers = [1, 2].map(
        () =>
          new SealService(db, sealStore, systemClock, {
            prefix: 'evidence/',
            retentionDays: 1,
            maxEventsPerSeal: 5,
          }),
      );
      const evidence = new EvidenceService(
        db,
        signingKeys,
        systemClock,
        new SealServiceSealing(sealers[0]!),
      );
      return { tenantId, decisions, evidence, sealers, sealStore };
    });
  }

  it('seals from two servers while decisions are made, without blocking or double sealing', async () => {
    const { tenantId, decisions, evidence, sealers, sealStore } =
      await tenantWithRefundPolicy();
    await runWithTenant(tenantId, async () => {
      const decide = () =>
        decisions.decide(tenantId, {
          agent: 'support-bot',
          tool: 'refund',
          params: { amount_minor: 300, currency: 'USD' },
        });
      const seal = async (i: number) => {
        for (let n = 0; n < 6; n++) await sealers[i % 2]!.sealTenant(tenantId);
      };
      const results = await Promise.allSettled([
        ...Array.from({ length: 30 }, decide),
        seal(0),
        seal(1),
      ]);
      expect(
        results
          .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
          .map((r) => String(r.reason)),
      ).toEqual([]);

      // Seal whatever the race left, then everything is sealed exactly once.
      await sealers[0]!.sealTenant(tenantId);
      const seals = await sealers[0]!.seals(tenantId);
      let next = 1;
      for (const s of seals) {
        expect(s.firstSeq).toBe(next);
        next = s.lastSeq + 1;
      }
      expect(next).toBe(32);
      expect(await sealStore.list(`evidence/${tenantId}/`)).toHaveLength(seals.length);
      expect(await evidence.verify(tenantId)).toMatchObject({
        ok: true,
        checked: 31,
        seals: { sealedThroughSeq: 31, unsealed: null, findings: [] },
      });
    });
  });
});
