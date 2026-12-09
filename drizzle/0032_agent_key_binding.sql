-- An agent key can be bound to the agents it may act for, as a gateway key
-- already is (docs/adr/0034). A key with no binding works as before: it may
-- name any agent. An organisation can refuse such keys with one switch.

-- Off for every organisation, so nothing that works today stops working.
ALTER TABLE "tenants" ADD COLUMN "bound_keys_only" boolean NOT NULL DEFAULT false;--> statement-breakpoint

-- The bindings live where the gateway keys' bindings do. The table keeps
-- its name: renaming it would break an API from before this migration while
-- a deploy is under way.
COMMENT ON TABLE "gateway_key_agents" IS
  'The agents a key may act for: every gateway key, and each agent key that is bound (docs/adr/0012, 0034).';--> statement-breakpoint

-- The key lookup now also says which agents an agent key is bound to (NULL
-- when it is bound to none) and whether its organisation refuses unbound
-- keys. A function's columns cannot be changed in place, so it is dropped
-- and made again. An API from before this migration reads the first four
-- columns by name and is not affected.
DROP FUNCTION riskbound_find_api_key(text);--> statement-breakpoint
CREATE FUNCTION riskbound_find_api_key(hash text)
  RETURNS TABLE (id uuid, tenant_id uuid, role text, agents text[], bound_keys_only boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT k.id, k.tenant_id, k.role,
      CASE
        WHEN k.role = 'gateway' THEN coalesce(b.agents, '{}'::text[])
        WHEN k.role = 'agent' THEN b.agents
      END,
      t.bound_keys_only
    FROM api_keys k
    JOIN tenants t ON t.id = k.tenant_id
    LEFT JOIN LATERAL (
      SELECT array_agg(g.agent_key ORDER BY g.agent_key) AS agents
      FROM gateway_key_agents g
      WHERE g.tenant_id = k.tenant_id AND g.api_key_id = k.id
    ) b ON true
    WHERE k.key_hash = hash AND k.revoked_at IS NULL
  $$;--> statement-breakpoint

REVOKE ALL ON FUNCTION riskbound_find_api_key(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION riskbound_find_api_key(text) TO riskbound_app;
