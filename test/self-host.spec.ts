import { eq } from 'drizzle-orm';
import { Pool } from 'pg';
import { loadEnv } from '../src/config/env';
import { createFirstTenant, createTenant, firstRunBanner } from '../src/db/create-tenant';
import * as schema from '../src/db/schema';
import { runWithTenant } from '../src/db/tenant-scope';
import { ApiKeysService } from '../src/modules/auth/api-keys.service';
import { EventLog } from '../src/modules/decisions/event-log';
import { EvidenceService } from '../src/modules/evidence/evidence.service';
import { SigningKeyStore } from '../src/modules/evidence/signing-keys';
import { PolicyStore } from '../src/modules/policy/policy.store';
import { SetupService } from '../src/modules/setup/setup.service';
import { createAppDb, createTestDatabase, REFUND_POLICY } from './helpers';
import { realPostgres } from './real-postgres';

// Self-host mode (docs/adr/0017). First run makes one tenant and one admin
// key while the database has none, and never again.

const NOW = new Date('2026-12-02T09:00:00.000Z');
const record = { eventLog: new EventLog(null), now: NOW };

async function databases() {
  const { client, owner } = await createTestDatabase();
  return { db: createAppDb(client), owner };
}

describe('self-host mode: config', () => {
  it('is off unless asked for', () => {
    expect(loadEnv({ DATABASE_URL: 'postgres://x' }).RISKBOUND_MODE).toBe('multi_tenant');
    const on = loadEnv({ DATABASE_URL: 'postgres://x', RISKBOUND_MODE: 'self_host' });
    expect(on.RISKBOUND_MODE).toBe('self_host');
    expect(on.RISKBOUND_TENANT_NAME).toBe('Self-hosted');
    expect(() =>
      loadEnv({ DATABASE_URL: 'postgres://x', RISKBOUND_MODE: 'single' }),
    ).toThrow(/RISKBOUND_MODE/);
  });
});

describe('self-host mode: first run', () => {
  it('makes one tenant and a working admin key on an empty database', async () => {
    const { db, owner } = await databases();
    const made = await createFirstTenant(db, ' Acme  Labs ', record);
    expect(made).not.toBeNull();

    const principal = await new ApiKeysService(db).verify(made!.adminKey);
    expect(principal).toMatchObject({ tenantId: made!.tenantId, role: 'admin' });
    const [tenant] = await owner.select().from(schema.tenants);
    expect(tenant!.name).toBe('Acme Labs');

    // The key's creation is in the evidence, without the key.
    const evts = await owner
      .select()
      .from(schema.events)
      .where(eq(schema.events.tenantId, made!.tenantId));
    expect(evts.map((e) => e.type)).toEqual(['api_key.created']);
    expect(evts[0]!.payload).toMatchObject({ key_id: made!.keyId, role: 'admin' });
    expect(JSON.stringify(evts)).not.toContain(made!.adminKey);
    const evidence = new EvidenceService(db, new SigningKeyStore(db), () => NOW, null);
    expect(
      await runWithTenant(made!.tenantId, () => evidence.verify(made!.tenantId)),
    ).toMatchObject({ ok: true });

    // The banner shows the key once, framed.
    const banner = firstRunBanner(made!, ' Acme  Labs ');
    expect(banner).toContain(`Admin key: ${made!.adminKey}`);
    expect(banner).toContain('"Acme Labs"');
  });

  it('makes nothing on any later start', async () => {
    const { db, owner } = await databases();
    expect(await createFirstTenant(db, 'Self-hosted', record)).not.toBeNull();
    expect(await createFirstTenant(db, 'Self-hosted', record)).toBeNull();
    expect(await createFirstTenant(db, 'Another name', record)).toBeNull();
    expect(await owner.select().from(schema.tenants)).toHaveLength(1);
    expect(await owner.select().from(schema.apiKeys)).toHaveLength(1);
  });

  it('makes nothing when a tenant was made another way', async () => {
    const { db, owner } = await databases();
    await createTenant(db, 'Made by create-tenant');
    expect(await createFirstTenant(db, 'Self-hosted', record)).toBeNull();
    expect(await owner.select().from(schema.tenants)).toHaveLength(1);
  });
});

describe('self-host mode: setup state', () => {
  it('says nothing about tenants on a multi-tenant server', async () => {
    const { db } = await databases();
    await createTenant(db, 'Acme');
    expect(await new SetupService(db, 'multi_tenant').state()).toEqual({
      mode: 'multi_tenant',
    });
  });

  it('follows first run, the agent key and the live policy', async () => {
    const { db } = await databases();
    const setup = new SetupService(db, 'self_host');
    expect(await setup.state()).toEqual({
      mode: 'self_host',
      tenant: false,
      agentKey: false,
      policy: false,
      done: false,
    });

    const made = (await createFirstTenant(db, 'Self-hosted', record))!;
    expect(await setup.state()).toMatchObject({
      tenant: true,
      agentKey: false,
      done: false,
    });

    await runWithTenant(made.tenantId, async () => {
      const keys = new ApiKeysService(db);
      const agentKey = await keys.create(made.tenantId, 'bot', 'agent');
      expect(await setup.state()).toMatchObject({
        agentKey: true,
        policy: false,
        done: false,
      });

      const policies = new PolicyStore(db, () => NOW, record.eventLog);
      const policy = await policies.create(made.tenantId, REFUND_POLICY);
      await policies.activate(made.tenantId, policy.version, 'test');
      expect(await setup.state()).toMatchObject({
        agentKey: true,
        policy: true,
        done: true,
      });

      // A revoked agent key does not count.
      await keys.revoke(made.tenantId, agentKey.id);
      expect(await setup.state()).toMatchObject({ agentKey: false, done: false });
    });
  });
});

// Several API processes starting at once on an empty database must still
// make one tenant. Needs a real server: the in-process Postgres runs one
// query at a time.
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('self-host first run on a real Postgres', () => {
  // A database of its own, so it starts empty whatever else ran first.
  const name = `riskbound_self_host_${process.pid}_${Date.now()}`;
  let admin: Pool;

  beforeAll(async () => {
    admin = new Pool({ connectionString: url!, max: 1 });
    await admin.query(`create database ${name}`);
  });

  afterAll(async () => {
    // pool.end() resolves before the server has closed each session. Forcing
    // the drop while one is still closing terminates it, and that client then
    // raises a 57P01 error nothing listens for. Wait for the sessions to go.
    for (let i = 0; i < 50; i++) {
      const { rows } = await admin.query<{ n: number }>(
        'select count(*)::int as n from pg_stat_activity where datname = $1',
        [name],
      );
      if (rows[0]!.n === 0) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    await admin.query(`drop database if exists ${name} with (force)`);
    await admin.end();
  });

  it('makes one tenant when several starts race', async () => {
    const own = new URL(url!);
    own.pathname = `/${name}`;
    const pg = await realPostgres(own.toString(), 10);
    try {
      const results = await Promise.all(
        Array.from({ length: 5 }, () => createFirstTenant(pg.app, 'Self-hosted', record)),
      );
      expect(results.filter((r) => r !== null)).toHaveLength(1);
      expect(await pg.owner.select().from(schema.tenants)).toHaveLength(1);
      expect(await pg.owner.select().from(schema.apiKeys)).toHaveLength(1);
    } finally {
      await pg.end();
    }
  });
});
