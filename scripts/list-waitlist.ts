import 'dotenv/config';
import { sql } from 'drizzle-orm';
import { createDb, createPool } from '../src/db/connection';
import { rowsOf } from '../src/db/rows';

// Prints the early-access waitlist as CSV, oldest first (docs/adr/0022).
// The API cannot read the list, so this runs as the owner of the tables,
// with the owner's DATABASE_URL.
//
// In the API image (compiled to cli/), through the migrate service, which
// connects as the owner:
//   docker compose -f docker-compose.deploy.yml run --rm -T migrate node cli/scripts/list-waitlist.js
// From a checkout:
//   npx ts-node scripts/list-waitlist.ts

const cell = (v: string | null) => `"${(v ?? '').replace(/"/g, '""')}"`;

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  const pool = createPool(url);
  try {
    const rows = rowsOf<{
      created_at: string;
      email: string;
      company: string;
      source: string | null;
      country: string | null;
      intent: string | null;
      referrer: string | null;
      landing: string | null;
      campaign: string | null;
    }>(
      await createDb(pool).execute(
        sql`select to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as created_at,
              email, company, source, country, intent, referrer, landing, campaign
            from site.waitlist_signups order by created_at`,
      ),
    );
    console.log('joined,email,company,source,country,intent,referrer,landing,campaign');
    for (const r of rows) {
      console.log(
        [
          r.created_at,
          r.email,
          r.company,
          r.source,
          r.country,
          r.intent,
          r.referrer,
          r.landing,
          r.campaign,
        ]
          .map(cell)
          .join(','),
      );
    }
  } finally {
    await pool.end();
  }
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  },
);
