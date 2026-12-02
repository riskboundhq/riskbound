import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import type * as schema from './schema';

// One type for the real connection, a transaction, and the in-process
// Postgres used in tests.
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

export const DB = Symbol('DB');
