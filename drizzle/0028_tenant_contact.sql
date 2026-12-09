-- Who to tell about an organisation on a hosted service: its name and the
-- address its invite was sent to, if it came from one (docs/adr/0030,
-- addendum). Used to email an organisation when one of its alerts is raised.
-- site.invites belongs to no tenant, so this runs as the owner and returns
-- only these two values for the one organisation asked about.
CREATE OR REPLACE FUNCTION riskbound_tenant_contact(p_tenant uuid)
  RETURNS TABLE (name text, contact_email text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, site, pg_temp
  AS $$
    SELECT t.name,
      (SELECT i.email FROM site.invites i WHERE i.tenant_id = t.id ORDER BY i.accepted_at DESC LIMIT 1)
    FROM public.tenants t
    WHERE t.id = p_tenant
  $$;--> statement-breakpoint

REVOKE ALL ON FUNCTION riskbound_tenant_contact(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION riskbound_tenant_contact(uuid) TO riskbound_app;
