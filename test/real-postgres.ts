import path from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';
import { createDb, createPool } from '../src/db/connection';
import { APP_ROLE, setAppRolePassword } from '../src/db/migrate';
import * as schema from '../src/db/schema';
import type { Db } from '../src/db/types';

// A real Postgres (TEST_DATABASE_URL), set up the way a deploy sets it up:
// migrations as the owner, then the app role gets a password, and the app
// connects as that role through the same pool the API uses.
export async function realPostgres(url: string, max = 20) {
  const ownerPool = new Pool({ connectionString: url, max: 5 });
  await migrate(drizzle(ownerPool), {
    migrationsFolder: path.resolve(__dirname, '../drizzle'),
  });
  const password = 'riskbound-app-test';
  await setAppRolePassword(ownerPool, password);
  const appUrl = new URL(url);
  appUrl.username = APP_ROLE;
  appUrl.password = password;
  const appPool = createPool(appUrl.toString(), max);
  return {
    owner: drizzle(ownerPool, { schema }) as unknown as Db,
    app: createDb(appPool),
    appPool,
    async end() {
      await appPool.end();
      await ownerPool.end();
    },
  };
}
