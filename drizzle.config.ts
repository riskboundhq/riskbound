import 'dotenv/config';
import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  // Community tables, then the Enterprise ones (docs/adr/0018). Generate
  // migrations with ee/ present, or drizzle-kit would drop its tables.
  schema: ['./src/db/schema/index.ts', './ee/src/db/schema.ts'],
  out: './drizzle',
  dialect: 'postgresql',
  dbCredentials: {
    // `generate` does not connect, so a placeholder is enough for it.
    url: process.env.DATABASE_URL ?? 'postgres://placeholder',
  },
  verbose: true,
  strict: true,
});
