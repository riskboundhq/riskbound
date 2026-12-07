-- Roles for people who sign in with SSO (docs/adr/0016, addendum).

-- Which claim of the ID token names a person's groups, which of its values
-- give which role, and the role for a person no value matches. A null
-- default means such a person may not sign in.
ALTER TABLE "sso_settings" ADD COLUMN "role_claim" text NOT NULL DEFAULT 'groups';--> statement-breakpoint
ALTER TABLE "sso_settings" ADD COLUMN "role_map" jsonb NOT NULL DEFAULT '{}';--> statement-breakpoint
ALTER TABLE "sso_settings" ADD COLUMN "default_role" text;--> statement-breakpoint
-- Until now everyone who signed in was an admin. Tenants that already use
-- SSO keep that, so an upgrade locks nobody out. They can tighten it.
UPDATE "sso_settings" SET "default_role" = 'admin';--> statement-breakpoint

-- The role a session was given at sign-in. Sessions open now were admins.
ALTER TABLE "user_sessions" ADD COLUMN "role" text NOT NULL DEFAULT 'admin';--> statement-breakpoint

-- Both lookups return more columns now. A function's return type cannot be
-- changed in place, so they are dropped and made again, with their grants.
DROP FUNCTION riskbound_find_sso_login(text);--> statement-breakpoint
DROP FUNCTION riskbound_find_user_session(text, timestamptz);--> statement-breakpoint

CREATE FUNCTION riskbound_find_sso_login(login text)
  RETURNS TABLE (tenant_id uuid, issuer text, client_id text, client_secret_name text,
    allowed_domains jsonb, role_claim text, role_map jsonb, default_role text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT s.tenant_id, s.issuer, s.client_id, s.client_secret_name, s.allowed_domains,
      s.role_claim, s.role_map, s.default_role
    FROM sso_settings s WHERE s.login_name = lower(login)
  $$;--> statement-breakpoint

CREATE FUNCTION riskbound_find_user_session(hash text, now_at timestamptz)
  RETURNS TABLE (id uuid, tenant_id uuid, issuer text, subject text, email text, name text, role text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT u.id, u.tenant_id, u.issuer, u.subject, u.email, u.name, u.role FROM user_sessions u
    WHERE u.token_hash = hash AND u.revoked_at IS NULL AND u.expires_at > now_at
  $$;--> statement-breakpoint

REVOKE ALL ON FUNCTION riskbound_find_sso_login(text), riskbound_find_user_session(text, timestamptz) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION riskbound_find_sso_login(text), riskbound_find_user_session(text, timestamptz) TO riskbound_app;
