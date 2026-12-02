-- Row-level security. See docs/adr/0015.
--
-- The API connects as riskbound_app, a role that cannot bypass row-level
-- security. Migrations run as the owner of the tables, which is not bound by
-- these policies. Each connection the API checks out carries the tenant of
-- the request in the setting app.tenant_id. Every tenant table lets
-- riskbound_app see and write only the rows of that tenant. With no tenant
-- set, it sees no rows and can write none.
--
-- The role is made here without a password and cannot log in. The deploy
-- gives it one from .env (src/db/migrate.ts, APP_DATABASE_PASSWORD).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'riskbound_app') THEN
    CREATE ROLE riskbound_app NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END
$$;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO riskbound_app;--> statement-breakpoint

-- The tenant of the current request, or null when none is set.
CREATE OR REPLACE FUNCTION riskbound_tenant_id() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.tenant_id', true), '')::uuid $$;--> statement-breakpoint

-- Turns on row-level security for one tenant table, with one policy keyed on
-- app.tenant_id, and gives riskbound_app read and write. Later migrations
-- call it for every new tenant table. Append-only tables then take back
-- UPDATE (see below).
CREATE OR REPLACE FUNCTION riskbound_secure_tenant_table(target regclass, key_column text DEFAULT 'tenant_id')
  RETURNS void
  LANGUAGE plpgsql
  AS $$
BEGIN
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', target);
  EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %s', target);
  EXECUTE format(
    'CREATE POLICY tenant_isolation ON %s TO riskbound_app USING (%I = riskbound_tenant_id()) WITH CHECK (%I = riskbound_tenant_id())',
    target, key_column, key_column
  );
  EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %s TO riskbound_app', target);
END
$$;--> statement-breakpoint

-- Every table with a tenant_id column, whichever migration made it.
DO $$
DECLARE
  t regclass;
BEGIN
  FOR t IN
    SELECT c.oid::regclass
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
    WHERE n.nspname = 'public' AND c.relkind = 'r'
  LOOP
    PERFORM riskbound_secure_tenant_table(t);
  END LOOP;
END
$$;--> statement-breakpoint

-- The tenants table is keyed on its own id.
SELECT riskbound_secure_tenant_table('tenants', 'id');--> statement-breakpoint

-- Append-only tables: the database now refuses an update or a delete from
-- the API, not just the code.
REVOKE UPDATE, DELETE ON events, evidence_seals, risk_scores FROM riskbound_app;--> statement-breakpoint

-- The one table the API deletes from: removing a Slack approver.
GRANT DELETE ON slack_approvers TO riskbound_app;--> statement-breakpoint

-- signing_keys holds the server's public keys and belongs to no tenant (ADR
-- 0007 addendum). No row-level security. The API registers and retires keys.
GRANT SELECT, INSERT, UPDATE ON signing_keys TO riskbound_app;--> statement-breakpoint

-- Three lookups that must look across tenants before the tenant is known.
-- Each runs as the owner (SECURITY DEFINER) and returns only what the
-- caller needs, never a row of another tenant.

-- The key behind a bearer token, by its SHA-256. The token proves the
-- tenant, so this is how a request learns it. For a gateway key it also
-- returns the agents the key is bound to (ADR 0012), read in the same step
-- because they are needed before the tenant is in scope. Only that key's
-- own bindings, never another key's or another tenant's.
CREATE OR REPLACE FUNCTION riskbound_find_api_key(hash text)
  RETURNS TABLE (id uuid, tenant_id uuid, role text, agents text[])
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT k.id, k.tenant_id, k.role,
      CASE WHEN k.role = 'gateway' THEN coalesce(
        (SELECT array_agg(g.agent_key ORDER BY g.agent_key) FROM gateway_key_agents g
         WHERE g.tenant_id = k.tenant_id AND g.api_key_id = k.id),
        '{}'::text[])
      END
    FROM api_keys k
    WHERE k.key_hash = hash AND k.revoked_at IS NULL
  $$;--> statement-breakpoint

-- Whether a tenant name is taken, ignoring case. create-tenant asks before
-- it makes a tenant.
CREATE OR REPLACE FUNCTION riskbound_tenant_name_taken(tenant_name text)
  RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$ SELECT EXISTS (SELECT 1 FROM tenants WHERE lower(name) = lower(tenant_name)) $$;--> statement-breakpoint

-- The ids of tenants with events not sealed yet and no backoff running. The
-- sealing schedule then seals each one under its own tenant.
CREATE OR REPLACE FUNCTION riskbound_tenants_due_for_seal(now_at timestamptz)
  RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT t.id FROM tenants t
    LEFT JOIN evidence_seal_status s ON s.tenant_id = t.id
    WHERE (s.next_attempt_at IS NULL OR s.next_attempt_at <= now_at)
      AND EXISTS (
        SELECT 1 FROM events e
        WHERE e.tenant_id = t.id
          AND e.seq > coalesce((SELECT max(es.last_seq) FROM evidence_seals es WHERE es.tenant_id = t.id), 0)
      )
  $$;--> statement-breakpoint

REVOKE ALL ON FUNCTION riskbound_find_api_key(text), riskbound_tenant_name_taken(text), riskbound_tenants_due_for_seal(timestamptz) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION riskbound_find_api_key(text), riskbound_tenant_name_taken(text), riskbound_tenants_due_for_seal(timestamptz) TO riskbound_app;--> statement-breakpoint
REVOKE ALL ON FUNCTION riskbound_secure_tenant_table(regclass, text) FROM PUBLIC;
