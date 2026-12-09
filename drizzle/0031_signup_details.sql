-- What a sign-up tells us beyond the address and the company (docs/adr/0022,
-- addendum): the country the request came from, what the person said they
-- want to do, and where they came from. The website works these out and
-- sends them; the API stores them as given. No IP address is stored.
ALTER TABLE site.waitlist_signups
  ADD COLUMN IF NOT EXISTS "country" text,
  ADD COLUMN IF NOT EXISTS "intent" text,
  ADD COLUMN IF NOT EXISTS "referrer" text,
  ADD COLUMN IF NOT EXISTS "landing" text,
  ADD COLUMN IF NOT EXISTS "campaign" text;--> statement-breakpoint

-- The three-argument function from migration 0013 stays, so an API from
-- before this migration keeps working while a deploy is under way.
CREATE OR REPLACE FUNCTION riskbound_join_waitlist(
    p_email text, p_company text, p_source text, p_country text, p_intent text,
    p_referrer text, p_landing text, p_campaign text)
  RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = site, pg_temp
  AS $$
    INSERT INTO site.waitlist_signups
      (email, company, source, country, intent, referrer, landing, campaign)
    VALUES (p_email, p_company, p_source, p_country, p_intent, p_referrer, p_landing, p_campaign)
    ON CONFLICT (lower(email)) DO NOTHING
  $$;--> statement-breakpoint

REVOKE ALL ON FUNCTION riskbound_join_waitlist(text, text, text, text, text, text, text, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION riskbound_join_waitlist(text, text, text, text, text, text, text, text) TO riskbound_app;--> statement-breakpoint

-- The operator's list, with the new columns. A function's columns cannot be
-- changed in place, so it is dropped and made again.
DROP FUNCTION riskbound_operator_waitlist();--> statement-breakpoint
CREATE FUNCTION riskbound_operator_waitlist()
  RETURNS TABLE (email text, company text, source text, created_at timestamp with time zone,
                 invited_at timestamp with time zone, invite_expires_at timestamp with time zone,
                 accepted_at timestamp with time zone, country text, intent text,
                 referrer text, landing text, campaign text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = site, pg_temp
  AS $$
    SELECT w.email, w.company, w.source, w.created_at, w.invited_at, i.expires_at, i.accepted_at,
           w.country, w.intent, w.referrer, w.landing, w.campaign
    FROM site.waitlist_signups w
    LEFT JOIN LATERAL (
      SELECT expires_at, accepted_at FROM site.invites
      WHERE lower(invites.email) = lower(w.email)
      ORDER BY (accepted_at IS NOT NULL) DESC, created_at DESC LIMIT 1
    ) i ON true
    ORDER BY w.created_at
  $$;--> statement-breakpoint

REVOKE ALL ON FUNCTION riskbound_operator_waitlist() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION riskbound_operator_waitlist() TO riskbound_app;
