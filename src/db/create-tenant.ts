import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { ApiKeysService } from '../modules/auth/api-keys.service';
import { rowsOf } from './rows';
import type { EventLog } from '../modules/decisions/event-log';
import { tenants } from './schema';
import { runWithTenant } from './tenant-scope';
import type { Db } from './types';

// Creates a tenant and its first admin key. Used by scripts/create-tenant.ts,
// the way to start a tenant in production, and by self-host first run.

export class TenantExistsError extends Error {
  constructor(readonly tenantName: string) {
    super(`A tenant named "${tenantName}" already exists. Nothing was created.`);
  }
}

export interface CreatedTenant {
  tenantId: string;
  keyId: string;
  keyPrefix: string;
  // The full admin key. Only its hash is stored, so this is the one chance
  // to see it.
  adminKey: string;
}

// Names are compared without case and outer spaces, so "Acme" and " acme"
// are the same tenant.
export function normaliseTenantName(name: string): string {
  return name.trim().replace(/\s+/g, ' ');
}

// Both ways to make a tenant take this lock first, so two at once take
// turns and the second sees the first one's tenant.
const CREATE_TENANT_LOCK = sql`select pg_advisory_xact_lock(hashtext('riskbound:create-tenant'))`;

function checkedName(rawName: string): string {
  const name = normaliseTenantName(rawName);
  if (!name) throw new Error('The tenant name is empty');
  if (name.length > 200) throw new Error('The tenant name is longer than 200 characters');
  return name;
}

// Inserts the tenant and its first admin key. Runs inside a transaction
// scoped to the new tenant.
async function insertTenant(tx: Db, tenantId: string, name: string, keyName: string) {
  const [tenant] = await tx.insert(tenants).values({ id: tenantId, name }).returning();
  const key = await new ApiKeysService(tx).create(tenant!.id, keyName, 'admin');
  return {
    tenantId: tenant!.id,
    keyId: key.id,
    keyPrefix: key.prefix,
    adminKey: key.key,
  };
}

export async function createTenant(
  db: Db,
  rawName: string,
  // An invite chooses the id first, to claim the invite for it, and names
  // the key after how the tenant came to be (docs/adr/0023).
  options: { tenantId?: string; keyName?: string } = {},
): Promise<CreatedTenant> {
  const name = checkedName(rawName);

  // The id is chosen here so the work can run scoped to the new tenant,
  // which is all row-level security lets it write (docs/adr/0015).
  const tenantId = options.tenantId ?? randomUUID();
  return runWithTenant(tenantId, () =>
    db.transaction(async (tx) => {
      // tenants.name has no unique index, and this command adds no migration.
      // A transaction-scoped advisory lock makes two runs at once take turns,
      // so the second one sees the first one's tenant and stops.
      await tx.execute(CREATE_TENANT_LOCK);
      // Other tenants are out of sight, so a function answers for them.
      const taken = rowsOf<{ taken: boolean }>(
        await tx.execute(sql`select riskbound_tenant_name_taken(${name}) as taken`),
      );
      if (taken[0]?.taken) throw new TenantExistsError(name);
      return insertTenant(
        tx as unknown as Db,
        tenantId,
        name,
        options.keyName ?? 'first admin key (create-tenant)',
      );
    }),
  );
}

// Self-host first run (docs/adr/0017). Makes one tenant and its admin key,
// but only when the database has no tenant at all. Returns null, and makes
// nothing, once any tenant exists, so it is safe on every start. The key's
// creation is an event, like a key made through the API.
export async function createFirstTenant(
  db: Db,
  rawName: string,
  record: { eventLog: EventLog; now: Date },
): Promise<CreatedTenant | null> {
  const name = checkedName(rawName);
  const tenantId = randomUUID();
  return runWithTenant(tenantId, () =>
    db.transaction(async (tx) => {
      await tx.execute(CREATE_TENANT_LOCK);
      const [state] = rowsOf<{ any: boolean }>(
        await tx.execute(sql`select riskbound_any_tenant() as any`),
      );
      // Fail closed: anything but a clear "no tenant" makes nothing.
      if (state?.any !== false) return null;
      const made = await insertTenant(
        tx as unknown as Db,
        tenantId,
        name,
        'first admin key (self-host first run)',
      );
      await record.eventLog.append(tx as unknown as Db, record.now, {
        tenantId,
        type: 'api_key.created',
        decisionId: null,
        payload: {
          key_id: made.keyId,
          prefix: made.keyPrefix,
          name: 'first admin key (self-host first run)',
          role: 'admin',
          actor: 'self-host first run',
        },
      });
      return made;
    }),
  );
}

// What the API prints once, on the first run of self-host mode.
export function firstRunBanner(made: CreatedTenant, name: string): string {
  const rule = '='.repeat(72);
  return [
    '',
    rule,
    'Riskbound self-host: first run',
    '',
    `Made the tenant "${normaliseTenantName(name)}" (${made.tenantId})`,
    'and its first admin key. The key is printed this once and never again:',
    'only its hash is kept.',
    '',
    `  Admin key: ${made.adminKey}`,
    '',
    'Sign in to the dashboard with it, where the first-run page makes an',
    'agent key and loads a starter policy. Store the key somewhere safe.',
    rule,
    '',
  ].join('\n');
}
