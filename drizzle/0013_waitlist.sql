-- The early-access waitlist for a hosted Riskbound (docs/adr/0022). It is
-- not tenant data, so it lives in its own schema, outside row-level
-- security and outside what riskbound_app can read. The API can only add a
-- row, through one function. Off unless WAITLIST=on.
CREATE SCHEMA IF NOT EXISTS site;--> statement-breakpoint

CREATE TABLE IF NOT EXISTS site.waitlist_signups (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "email" text NOT NULL,
  "company" text NOT NULL,
  "source" text,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);--> statement-breakpoint

-- One row per address, whatever its case.
CREATE UNIQUE INDEX IF NOT EXISTS waitlist_signups_email ON site.waitlist_signups (lower("email"));--> statement-breakpoint

-- Adds a signup. A second signup with the same address changes nothing and
-- returns the same answer, so the caller cannot learn who is on the list.
CREATE OR REPLACE FUNCTION riskbound_join_waitlist(p_email text, p_company text, p_source text)
  RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = site, pg_temp
  AS $$
    INSERT INTO site.waitlist_signups (email, company, source)
    VALUES (p_email, p_company, p_source)
    ON CONFLICT (lower(email)) DO NOTHING
  $$;--> statement-breakpoint

REVOKE ALL ON SCHEMA site FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION riskbound_join_waitlist(text, text, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION riskbound_join_waitlist(text, text, text) TO riskbound_app;
