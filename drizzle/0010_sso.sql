CREATE TABLE "sso_settings" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"login_name" text NOT NULL,
	"issuer" text NOT NULL,
	"client_id" text NOT NULL,
	"client_secret_name" text,
	"allowed_domains" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"require_sso" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"issuer" text NOT NULL,
	"subject" text NOT NULL,
	"email" text,
	"name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "sso_settings" ADD CONSTRAINT "sso_settings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_sessions" ADD CONSTRAINT "user_sessions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sso_settings_login_name_uq" ON "sso_settings" USING btree ("login_name");--> statement-breakpoint
CREATE UNIQUE INDEX "user_sessions_token_hash_uq" ON "user_sessions" USING btree ("token_hash");--> statement-breakpoint

-- Row-level security for both tables (ADR 0015). Sessions are revoked, not
-- deleted, so the app gets no DELETE.
SELECT riskbound_secure_tenant_table('sso_settings');--> statement-breakpoint
SELECT riskbound_secure_tenant_table('user_sessions');--> statement-breakpoint

-- Two lookups that run before the tenant is known (ADR 0016). Each returns
-- only what sign-in needs.

-- The SSO settings behind the organisation name typed on the sign-in page.
-- No secret is stored, so none can leak.
CREATE OR REPLACE FUNCTION riskbound_find_sso_login(login text)
  RETURNS TABLE (tenant_id uuid, issuer text, client_id text, client_secret_name text, allowed_domains jsonb)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT s.tenant_id, s.issuer, s.client_id, s.client_secret_name, s.allowed_domains
    FROM sso_settings s WHERE s.login_name = lower(login)
  $$;--> statement-breakpoint

-- The live session behind a dashboard token, by its SHA-256.
CREATE OR REPLACE FUNCTION riskbound_find_user_session(hash text, now_at timestamptz)
  RETURNS TABLE (id uuid, tenant_id uuid, issuer text, subject text, email text, name text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT u.id, u.tenant_id, u.issuer, u.subject, u.email, u.name FROM user_sessions u
    WHERE u.token_hash = hash AND u.revoked_at IS NULL AND u.expires_at > now_at
  $$;--> statement-breakpoint

REVOKE ALL ON FUNCTION riskbound_find_sso_login(text), riskbound_find_user_session(text, timestamptz) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION riskbound_find_sso_login(text), riskbound_find_user_session(text, timestamptz) TO riskbound_app;
