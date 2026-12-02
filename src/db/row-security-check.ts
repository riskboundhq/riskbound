import { sql } from 'drizzle-orm';
import { rowsOf } from './rows';
import type { Db } from './types';

// Row-level security holds only if the API's database role cannot bypass
// it: not a superuser, no BYPASSRLS, and not the owner of the tables
// (docs/adr/0015). Returns what is wrong, or null when it holds.
export async function rowSecurityProblem(db: Db): Promise<string | null> {
  const [role] = rowsOf<{
    name: string;
    superuser: boolean;
    bypass: boolean;
    owner: boolean;
  }>(
    await db.execute(sql`
      select r.rolname as name, r.rolsuper as superuser, r.rolbypassrls as bypass,
        exists (
          select 1 from pg_class c
          join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'public' and c.relrowsecurity
            and pg_has_role(current_user, c.relowner, 'USAGE')
        ) as owner
      from pg_roles r where r.rolname = current_user`),
  );
  if (!role) return 'The database role could not be read';
  const why = role.superuser
    ? 'is a superuser'
    : role.bypass
      ? 'has BYPASSRLS'
      : role.owner
        ? 'owns the tables'
        : null;
  return why
    ? `The database role "${role.name}" ${why}, so row-level security does not apply to it. Connect as riskbound_app (docs/deployment.md).`
    : null;
}
