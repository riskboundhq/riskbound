import 'dotenv/config';
import { parseArgs } from 'node:util';
import { createDb, createPool } from '../src/db/connection';
import { createTenant, TenantExistsError } from '../src/db/create-tenant';

// Creates a tenant and its first admin key, and prints the key once.
// Unlike seed-dev, it runs in production. It needs only DATABASE_URL, and
// it refuses a name that already exists (ignoring case), so a second run
// creates nothing.
//
// In the API image (compiled to cli/):
//   node cli/scripts/create-tenant.js "Acme"
//   docker compose run --rm api node cli/scripts/create-tenant.js --name "Acme"
// From a checkout:
//   npx ts-node scripts/create-tenant.ts --name "Acme"
//
// Exit codes: 0 created, 2 bad arguments, 3 the name exists, 1 any other
// error.

const USAGE = 'Usage: create-tenant <tenant name>, or create-tenant --name <tenant name>';

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    options: { name: { type: 'string' } },
    allowPositionals: true,
    strict: true,
  });
  // The name comes from --name or as the one plain argument, not both.
  const names = [...(values.name ? [values.name] : []), ...positionals];
  if (names.length !== 1) {
    console.error(USAGE);
    return 2;
  }
  const name = names[0]!;
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');

  const pool = createPool(url);
  try {
    const created = await createTenant(createDb(pool), name);
    console.log(`Tenant created: ${created.tenantId}`);
    console.log(`Admin key id: ${created.keyId} (prefix ${created.keyPrefix})`);
    console.log(`Admin key: ${created.adminKey}`);
    console.log('Store it now. It cannot be shown again: only its hash is kept.');
    return 0;
  } catch (err) {
    if (err instanceof TenantExistsError) {
      console.error(err.message);
      return 3;
    }
    throw err;
  } finally {
    await pool.end();
  }
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  },
);
