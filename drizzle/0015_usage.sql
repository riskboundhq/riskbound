ALTER TABLE "tenants" ADD COLUMN "action_limit" integer;--> statement-breakpoint

-- Whether an open invite for this address was made since a given time. The
-- self-serve sign-up asks before sending another link, so one address
-- cannot be used to send mail over and over (docs/adr/0024).
CREATE OR REPLACE FUNCTION riskbound_recent_invite(p_email text, p_since timestamp with time zone)
  RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = site, pg_temp
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM site.invites
      WHERE lower(email) = lower(p_email) AND created_at >= p_since AND accepted_at IS NULL
    )
  $$;--> statement-breakpoint

REVOKE ALL ON FUNCTION riskbound_recent_invite(text, timestamp with time zone) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION riskbound_recent_invite(text, timestamp with time zone) TO riskbound_app;
