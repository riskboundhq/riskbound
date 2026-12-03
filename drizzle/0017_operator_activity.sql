-- Activity for the operator's console on a hosted service (docs/adr/0026):
-- what each tenant has done lately, and day-by-day totals. Like the other
-- operator functions, these answer across tenants and are reached only
-- with the operator key.

-- Per tenant: when it last asked for a decision, how many it asked for
-- since a given time, how many of those were not plain allows, and how many
-- agents it has registered.
CREATE OR REPLACE FUNCTION riskbound_operator_tenant_activity(p_since timestamp with time zone)
  RETURNS TABLE (id uuid, last_active_at timestamp with time zone, recent_actions integer,
                 recent_held integer, recent_blocked integer, agents integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT t.id,
      (SELECT max(d.created_at) FROM public.decisions d WHERE d.tenant_id = t.id),
      (SELECT count(*)::int FROM public.decisions d WHERE d.tenant_id = t.id AND d.created_at >= p_since),
      (SELECT count(*)::int FROM public.decisions d WHERE d.tenant_id = t.id AND d.created_at >= p_since AND d.outcome = 'ask_human'),
      (SELECT count(*)::int FROM public.decisions d WHERE d.tenant_id = t.id AND d.created_at >= p_since AND d.outcome = 'block'),
      (SELECT count(*)::int FROM public.agents a WHERE a.tenant_id = t.id)
    FROM public.tenants t
  $$;--> statement-breakpoint

-- One row per UTC day since a given day: sign-ups, tenants made, and
-- checked actions across every tenant. Days with nothing are included.
CREATE OR REPLACE FUNCTION riskbound_operator_daily(p_since date)
  RETURNS TABLE (day date, signups integer, tenants integer, checked_actions integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, site, pg_temp
  AS $$
    SELECT g.day::date,
      (SELECT count(*)::int FROM site.waitlist_signups w
        WHERE (w.created_at AT TIME ZONE 'UTC')::date = g.day::date),
      (SELECT count(*)::int FROM public.tenants t
        WHERE (t.created_at AT TIME ZONE 'UTC')::date = g.day::date),
      (SELECT count(*)::int FROM public.decisions d
        WHERE d.created_at >= g.day AND d.created_at < g.day + interval '1 day')
    FROM generate_series(p_since::timestamp, (now() AT TIME ZONE 'UTC')::date::timestamp, interval '1 day') AS g(day)
    ORDER BY g.day
  $$;--> statement-breakpoint

REVOKE ALL ON FUNCTION riskbound_operator_tenant_activity(timestamp with time zone), riskbound_operator_daily(date) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION riskbound_operator_tenant_activity(timestamp with time zone), riskbound_operator_daily(date) TO riskbound_app;
