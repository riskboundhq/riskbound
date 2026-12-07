-- SAML 2.0 sign-in, next to OpenID Connect (docs/adr/0016, addendum).

-- Which protocol a tenant's people sign in with. For SAML, `issuer` is the
-- identity provider's entity ID and `client_id` is this service's own
-- entity ID, which the provider names as the audience.
ALTER TABLE "sso_settings" ADD COLUMN "protocol" text NOT NULL DEFAULT 'oidc';--> statement-breakpoint
-- Where the browser is sent to sign in.
ALTER TABLE "sso_settings" ADD COLUMN "saml_entry_point" text;--> statement-breakpoint
-- The provider's signing certificate or public key, as PEM. Public data.
ALTER TABLE "sso_settings" ADD COLUMN "saml_idp_cert" text;--> statement-breakpoint

-- Which protocol opened a session.
ALTER TABLE "user_sessions" ADD COLUMN "protocol" text NOT NULL DEFAULT 'oidc';--> statement-breakpoint

-- Every SAML assertion accepted, until it would expire anyway, so the same
-- assertion cannot open a second session.
CREATE TABLE "saml_assertions" (
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id"),
  "key" text NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  CONSTRAINT "saml_assertions_pk" PRIMARY KEY ("tenant_id", "key")
);--> statement-breakpoint
CREATE INDEX "saml_assertions_expires_idx" ON "saml_assertions" ("expires_at");--> statement-breakpoint
SELECT riskbound_secure_tenant_table('saml_assertions');--> statement-breakpoint
REVOKE UPDATE ON "saml_assertions" FROM riskbound_app;--> statement-breakpoint
-- Old rows are removed when new ones are added.
GRANT DELETE ON "saml_assertions" TO riskbound_app;--> statement-breakpoint

-- The sign-in lookup returns the SAML settings too.
DROP FUNCTION riskbound_find_sso_login(text);--> statement-breakpoint
CREATE FUNCTION riskbound_find_sso_login(login text)
  RETURNS TABLE (tenant_id uuid, issuer text, client_id text, client_secret_name text,
    allowed_domains jsonb, role_claim text, role_map jsonb, default_role text,
    protocol text, saml_entry_point text, saml_idp_cert text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT s.tenant_id, s.issuer, s.client_id, s.client_secret_name, s.allowed_domains,
      s.role_claim, s.role_map, s.default_role, s.protocol, s.saml_entry_point, s.saml_idp_cert
    FROM sso_settings s WHERE s.login_name = lower(login)
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION riskbound_find_sso_login(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION riskbound_find_sso_login(text) TO riskbound_app;
