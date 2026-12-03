-- The operator's view of tenants on a hosted service, and usage alerts
-- (docs/adr/0025). The operator belongs to no tenant, so these functions
-- answer across tenants. Only a caller holding the operator key reaches
-- them through the API.

-- One row per alert already raised, so each is raised once a month.
CREATE TABLE IF NOT EXISTS site.usage_alerts (
  "tenant_id" uuid NOT NULL,
  "month" date NOT NULL,
  -- Percent of the allowance: 80 or 100.
  "level" integer NOT NULL,
  "raised_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("tenant_id", "month", "level")
);--> statement-breakpoint

-- Every tenant with its limit, its checked actions since a given time, and
-- the address its invite was sent to, if it came from one.
CREATE OR REPLACE FUNCTION riskbound_operator_tenants(p_since timestamp with time zone)
  RETURNS TABLE (id uuid, name text, created_at timestamp with time zone, action_limit integer,
                 checked_actions integer, contact_email text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, site, pg_temp
  AS $$
    SELECT t.id, t.name, t.created_at, t.action_limit,
      (SELECT count(*)::int FROM public.decisions d WHERE d.tenant_id = t.id AND d.created_at >= p_since),
      (SELECT i.email FROM site.invites i WHERE i.tenant_id = t.id ORDER BY i.accepted_at DESC LIMIT 1)
    FROM public.tenants t
    ORDER BY t.created_at
  $$;--> statement-breakpoint

-- Sets one tenant's monthly limit. Null goes back to the server's default;
-- 0 means no limit. False when there is no such tenant.
CREATE OR REPLACE FUNCTION riskbound_set_action_limit(p_tenant uuid, p_limit integer)
  RETURNS boolean
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    WITH changed AS (
      UPDATE public.tenants SET action_limit = p_limit WHERE id = p_tenant RETURNING 1
    )
    SELECT EXISTS (SELECT 1 FROM changed)
  $$;--> statement-breakpoint

-- Records that an alert is being raised. Claimed is true the first time for
-- a tenant, month and level, and false after that. Also returns who to tell.
CREATE OR REPLACE FUNCTION riskbound_claim_usage_alert(p_tenant uuid, p_month date, p_level integer)
  RETURNS TABLE (claimed boolean, name text, contact_email text)
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = public, site, pg_temp
  AS $$
    WITH ins AS (
      INSERT INTO site.usage_alerts (tenant_id, month, level) VALUES (p_tenant, p_month, p_level)
      ON CONFLICT DO NOTHING RETURNING 1
    )
    SELECT EXISTS (SELECT 1 FROM ins),
      (SELECT t.name FROM public.tenants t WHERE t.id = p_tenant),
      (SELECT i.email FROM site.invites i WHERE i.tenant_id = p_tenant ORDER BY i.accepted_at DESC LIMIT 1)
  $$;--> statement-breakpoint

REVOKE ALL ON FUNCTION riskbound_operator_tenants(timestamp with time zone),
  riskbound_set_action_limit(uuid, integer), riskbound_claim_usage_alert(uuid, date, integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION riskbound_operator_tenants(timestamp with time zone),
  riskbound_set_action_limit(uuid, integer), riskbound_claim_usage_alert(uuid, date, integer) TO riskbound_app;
