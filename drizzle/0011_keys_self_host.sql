-- Key routes and self-host mode. See docs/adr/0017.

-- When a key last authenticated a request. A hint shown in key listings,
-- not evidence. The API already has UPDATE on api_keys (migration 0009).
ALTER TABLE "api_keys" ADD COLUMN "last_used_at" timestamp with time zone;--> statement-breakpoint

-- Two lookups for self-host mode that run before any tenant is known
-- (docs/adr/0015). Each returns counts or a yes or no, never a row.

-- Whether any tenant exists. Self-host first run makes one tenant only
-- when this is false.
CREATE OR REPLACE FUNCTION riskbound_any_tenant()
  RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$ SELECT EXISTS (SELECT 1 FROM tenants) $$;--> statement-breakpoint

-- How far setup has got, for the dashboard's first-run page. The API asks
-- only in self-host mode, where there is one tenant.
CREATE OR REPLACE FUNCTION riskbound_setup_state()
  RETURNS TABLE (tenants integer, live_agent_keys integer, active_policies integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT
      (SELECT count(*)::int FROM tenants),
      (SELECT count(*)::int FROM api_keys WHERE role = 'agent' AND revoked_at IS NULL),
      (SELECT count(*)::int FROM policies WHERE active)
  $$;--> statement-breakpoint

REVOKE ALL ON FUNCTION riskbound_any_tenant(), riskbound_setup_state() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION riskbound_any_tenant(), riskbound_setup_state() TO riskbound_app;
