import { createTenant, TenantExistsError } from '../src/db/create-tenant';
import * as schema from '../src/db/schema';
import type { Db } from '../src/db/types';
import { ApiKeysService } from '../src/modules/auth/api-keys.service';
import { createAppDb, createTestDatabase } from './helpers';
import { realPostgres } from './real-postgres';

// create-tenant runs as the app role, under row-level security, as it does
// on the server. The owner handle only checks what was written.
async function databases() {
  const { client, owner } = await createTestDatabase();
  return { db: createAppDb(client), owner };
}

describe('create-tenant', () => {
  it('creates a tenant with a working admin key', async () => {
    const { db, owner } = await databases();
    const created = await createTenant(db, '  Acme   Payments ');

    const principal = await new ApiKeysService(db).verify(created.adminKey);
    expect(principal).toEqual({
      tenantId: created.tenantId,
      keyId: created.keyId,
      role: 'admin',
      agents: [],
      bound: false,
      boundKeysOnly: false,
    });
    const [tenant] = await owner.select().from(schema.tenants);
    expect(tenant!.name).toBe('Acme Payments');
  });

  it('refuses the same name twice, whatever the case, and creates nothing more', async () => {
    const { db, owner } = await databases();
    await createTenant(db, 'Acme');
    await expect(createTenant(db, 'ACME ')).rejects.toBeInstanceOf(TenantExistsError);
    expect(await owner.select().from(schema.tenants)).toHaveLength(1);
    expect(await owner.select().from(schema.apiKeys)).toHaveLength(1);
  });

  it('refuses an empty name', async () => {
    const { db } = await databases();
    await expect(createTenant(db, '   ')).rejects.toThrow(/empty/);
  });
});

// Two runs at the same moment must still create one tenant. Needs a real
// server: the in-process Postgres runs one query at a time.
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('create-tenant on a real Postgres', () => {
  let pg: Awaited<ReturnType<typeof realPostgres>>;
  let db: Db;

  beforeAll(async () => {
    pg = await realPostgres(url!, 10);
    db = pg.app;
  });

  afterAll(async () => {
    await pg.end();
  });

  it('creates one tenant when two runs race', async () => {
    const name = `Race ${Date.now()} ${Math.random()}`;
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => createTenant(db, name)),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of results.filter((r) => r.status === 'rejected')) {
      expect((r as PromiseRejectedResult).reason).toBeInstanceOf(TenantExistsError);
    }
  });
});
