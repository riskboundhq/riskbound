-- Invites: how a hosted Riskbound turns a waitlist signup into a tenant
-- (docs/adr/0023). Like the waitlist, this is not tenant data and lives in
-- the site schema, which riskbound_app cannot touch. The API reaches it only
-- through the functions below, and only for a caller holding the operator
-- key or an invite token.
ALTER TABLE site.waitlist_signups ADD COLUMN IF NOT EXISTS "invited_at" timestamp with time zone;--> statement-breakpoint

CREATE TABLE IF NOT EXISTS site.invites (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- SHA-256 of the token, hex. The token itself is never stored.
  "token_hash" text NOT NULL UNIQUE,
  "email" text NOT NULL,
  "company" text NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "expires_at" timestamp with time zone NOT NULL,
  "accepted_at" timestamp with time zone,
  -- The tenant the invite became. Not a foreign key: tenants is in public.
  "tenant_id" uuid
);--> statement-breakpoint

-- The waitlist for the operator, oldest first, with each signup's latest
-- invite.
CREATE OR REPLACE FUNCTION riskbound_operator_waitlist()
  RETURNS TABLE (email text, company text, source text, created_at timestamp with time zone,
                 invited_at timestamp with time zone, invite_expires_at timestamp with time zone,
                 accepted_at timestamp with time zone)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = site, pg_temp
  AS $$
    SELECT w.email, w.company, w.source, w.created_at, w.invited_at, i.expires_at, i.accepted_at
    FROM site.waitlist_signups w
    LEFT JOIN LATERAL (
      SELECT expires_at, accepted_at FROM site.invites
      WHERE lower(invites.email) = lower(w.email)
      ORDER BY (accepted_at IS NOT NULL) DESC, created_at DESC LIMIT 1
    ) i ON true
    ORDER BY w.created_at
  $$;--> statement-breakpoint

-- Stores an invite and marks the signup, if there is one, as invited.
CREATE OR REPLACE FUNCTION riskbound_create_invite(p_email text, p_company text, p_token_hash text,
                                                   p_expires_at timestamp with time zone)
  RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = site, pg_temp
  AS $$
    INSERT INTO site.invites (email, company, token_hash, expires_at)
    VALUES (p_email, p_company, p_token_hash, p_expires_at);
    UPDATE site.waitlist_signups SET invited_at = now() WHERE lower(email) = lower(p_email);
  $$;--> statement-breakpoint

-- What an invite token stands for. No row for an unknown token.
CREATE OR REPLACE FUNCTION riskbound_invite_state(p_token_hash text)
  RETURNS TABLE (email text, company text, expires_at timestamp with time zone,
                 accepted_at timestamp with time zone)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = site, pg_temp
  AS $$
    SELECT email, company, expires_at, accepted_at FROM site.invites WHERE token_hash = p_token_hash
  $$;--> statement-breakpoint

-- Claims an open invite for a tenant. True once, for one caller: a second
-- claim, an expired invite or an unknown token gets false.
CREATE OR REPLACE FUNCTION riskbound_claim_invite(p_token_hash text, p_tenant_id uuid)
  RETURNS boolean
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = site, pg_temp
  AS $$
    WITH claimed AS (
      UPDATE site.invites SET accepted_at = now(), tenant_id = p_tenant_id
      WHERE token_hash = p_token_hash AND accepted_at IS NULL AND expires_at > now()
      RETURNING 1
    )
    SELECT EXISTS (SELECT 1 FROM claimed)
  $$;--> statement-breakpoint

-- Gives a claim back when making the tenant failed, so the person can try
-- again. Only the claim made for that tenant id.
CREATE OR REPLACE FUNCTION riskbound_release_invite(p_token_hash text, p_tenant_id uuid)
  RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = site, pg_temp
  AS $$
    UPDATE site.invites SET accepted_at = NULL, tenant_id = NULL
    WHERE token_hash = p_token_hash AND tenant_id = p_tenant_id
  $$;--> statement-breakpoint

REVOKE ALL ON FUNCTION riskbound_operator_waitlist(), riskbound_create_invite(text, text, text, timestamp with time zone),
  riskbound_invite_state(text), riskbound_claim_invite(text, uuid), riskbound_release_invite(text, uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION riskbound_operator_waitlist(), riskbound_create_invite(text, text, text, timestamp with time zone),
  riskbound_invite_state(text), riskbound_claim_invite(text, uuid), riskbound_release_invite(text, uuid) TO riskbound_app;
