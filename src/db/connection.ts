import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool, type PoolClient } from 'pg';
import * as schema from './schema';
import { currentTenantId } from './tenant-scope';
import type { Db } from './types';

// Sets the tenant for row-level security (docs/adr/0015). Session-level, so
// it holds for every statement and transaction on the connection until the
// next checkout sets it again. An empty value means no tenant: no rows.
const SET_TENANT_SQL = "select set_config('app.tenant_id', $1, false)";

// A pool whose every checkout first tells Postgres the tenant in scope
// (tenant-scope.ts). Both ways drizzle uses a pool go through it: a
// transaction checks out a client, and a single query borrows one.
export function createPool(databaseUrl: string, max = 10): Pool {
  return scopeToTenant(new Pool({ connectionString: databaseUrl, max }));
}

function scopeToTenant(pool: Pool): Pool {
  const checkout = pool.connect.bind(pool) as () => Promise<PoolClient>;
  // What each connection was last set to. Only this code sets it, always
  // outside a transaction, so it is committed and a rollback cannot undo
  // it. Skipping the call when it already matches saves a round trip.
  const setTo = new WeakMap<PoolClient, string>();

  const connect = async (): Promise<PoolClient> => {
    const client = await checkout();
    const tenant = currentTenantId() ?? '';
    if (setTo.get(client) === tenant) return client;
    try {
      setTo.delete(client);
      await client.query(SET_TENANT_SQL, [tenant]);
      setTo.set(client, tenant);
    } catch (err) {
      // Never hand out a connection that may still carry another tenant.
      client.release(err instanceof Error ? err : new Error(String(err)));
      throw err;
    }
    return client;
  };

  const query = async (config: unknown, values?: unknown) => {
    if (typeof values === 'function') {
      throw new Error('Callback queries are not supported on this pool');
    }
    const client = await connect();
    try {
      const result = await client.query(config as string, values as unknown[]);
      client.release();
      return result;
    } catch (err) {
      // As pg's own pool.query does: a client that failed is not reused.
      client.release(err instanceof Error ? err : new Error(String(err)));
      throw err;
    }
  };

  return Object.assign(pool, { connect, query });
}

export function createDb(pool: Pool): Db {
  return drizzle(pool, { schema }) as unknown as Db;
}
