import 'dotenv/config';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';

// The role the API connects as. Migration 0009 makes it, unable to log in
// and unable to bypass row-level security (docs/adr/0015).
export const APP_ROLE = 'riskbound_app';

// Lets the app role log in with this password. Run on every deploy, so a
// changed secret takes effect on the next deploy.
export async function setAppRolePassword(pool: Pool, password: string): Promise<void> {
  if (!password) throw new Error('The app role password is empty');
  // ALTER ROLE takes no parameters, so Postgres builds the statement and
  // quotes the password itself.
  const built = await pool.query<{ statement: string }>(
    'select format($$alter role %I with login password %L$$, $1::text, $2::text) as statement',
    [APP_ROLE, password],
  );
  await pool.query(built.rows[0]!.statement);
}

// The drizzle/ folder at the repository or image root. This file runs from
// src/db in the source tree and from dist/src/db once built, so it looks up
// from here instead of guessing a depth.
function migrationsFolder(): string {
  for (let dir = __dirname; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, 'drizzle');
    if (existsSync(path.join(candidate, 'meta', '_journal.json'))) return candidate;
    if (path.dirname(dir) === dir) {
      throw new Error(`No drizzle/ folder with a migration journal above ${__dirname}`);
    }
  }
}

// Runs pending migrations, then exits. Deploys run this before switching
// to the new code, so a failed migration leaves the old code serving.
// DATABASE_URL here is the owner of the tables, not the app role. When
// APP_DATABASE_PASSWORD is set, the app role gets it as its password.
async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  const pool = new Pool({ connectionString: url, max: 1 });
  try {
    await migrate(drizzle(pool), { migrationsFolder: migrationsFolder() });
    console.warn('migrations applied');
    const password = process.env.APP_DATABASE_PASSWORD;
    if (password) {
      await setAppRolePassword(pool, password);
      console.warn(`${APP_ROLE} can log in`);
    }
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
