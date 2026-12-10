-- People of an organisation who sign in to the dashboard as themselves,
-- with a passkey (docs/adr/0040). Until now a person signed in with a
-- shared admin key and typed their own name, unless the organisation had
-- Enterprise sign-in. Now an admin adds people, each adds a passkey from a
-- one-time link, and every change records who made it.

-- Off for every organisation, so nothing that works today stops working.
-- On, an admin key no longer signs a person in to the dashboard and no
-- longer answers an approval.
ALTER TABLE "tenants" ADD COLUMN "people_only" boolean NOT NULL DEFAULT false;--> statement-breakpoint

CREATE TABLE "people" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id"),
  "email" text NOT NULL,
  "name" text NOT NULL,
  "role" text NOT NULL CHECK ("role" IN ('viewer', 'approver', 'admin')),
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "created_by" text NOT NULL,
  -- A person is removed, not deleted, so the record still names them.
  "removed_at" timestamp with time zone
);--> statement-breakpoint
CREATE UNIQUE INDEX "people_email_uq" ON "people" ("tenant_id", lower("email")) WHERE "removed_at" IS NULL;--> statement-breakpoint

CREATE TABLE "person_passkeys" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id"),
  "person_id" uuid NOT NULL REFERENCES "people"("id"),
  -- The passkey's own id, as the browser gives it (base64url).
  "credential_id" text NOT NULL UNIQUE,
  -- The public half of the passkey (COSE, base64url). The private half
  -- never leaves the person's device, so nothing here can sign in.
  "public_key" text NOT NULL,
  "counter" bigint NOT NULL DEFAULT 0,
  -- How the browser can reach the passkey, as a JSON list. A hint only.
  "transports" text,
  "label" text,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "last_used_at" timestamp with time zone,
  "removed_at" timestamp with time zone
);--> statement-breakpoint
CREATE INDEX "person_passkeys_person_idx" ON "person_passkeys" ("tenant_id", "person_id");--> statement-breakpoint

-- Short-lived values, each stored as the SHA-256 of the value and never as
-- the value itself:
--   link   a one-time link that lets its holder add a passkey for a person
--   once   a sign-in or registration challenge that has been used, kept so
--          that it cannot be used a second time
CREATE TABLE "person_tokens" (
  "token_hash" text PRIMARY KEY,
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id"),
  "kind" text NOT NULL CHECK ("kind" IN ('link', 'once')),
  "person_id" uuid REFERENCES "people"("id"),
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "expires_at" timestamp with time zone NOT NULL,
  "used_at" timestamp with time zone
);--> statement-breakpoint
CREATE INDEX "person_tokens_expires_idx" ON "person_tokens" ("tenant_id", "expires_at");--> statement-breakpoint

-- A signed-in browser. Only the SHA-256 of its token is kept. It holds the
-- role the person had when they signed in. Revoked, never deleted.
CREATE TABLE "person_sessions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id"),
  "token_hash" text NOT NULL UNIQUE,
  "person_id" uuid NOT NULL REFERENCES "people"("id"),
  "passkey_id" uuid NOT NULL REFERENCES "person_passkeys"("id"),
  "role" text NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "expires_at" timestamp with time zone NOT NULL,
  "revoked_at" timestamp with time zone
);--> statement-breakpoint
CREATE INDEX "person_sessions_person_idx" ON "person_sessions" ("tenant_id", "person_id");--> statement-breakpoint

SELECT riskbound_secure_tenant_table('people');--> statement-breakpoint
SELECT riskbound_secure_tenant_table('person_sessions');--> statement-breakpoint
SELECT riskbound_secure_tenant_table('person_passkeys');--> statement-breakpoint
SELECT riskbound_secure_tenant_table('person_tokens');--> statement-breakpoint
-- Used challenges and links that ran out are cleared away.
GRANT DELETE ON person_tokens TO riskbound_app;--> statement-breakpoint

-- Four lookups that run before the tenant is known. Each returns only what
-- sign-in needs.

-- The passkey a browser names at sign-in, with what is needed to check its
-- signature and who it belongs to. No row for a removed passkey or person.
CREATE OR REPLACE FUNCTION riskbound_find_person_passkey(p_credential_id text)
  RETURNS TABLE (id uuid, tenant_id uuid, person_id uuid, public_key text, counter bigint,
                 transports text, email text, name text, role text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT k.id, k.tenant_id, k.person_id, k.public_key, k.counter, k.transports,
           p.email, p.name, p.role
    FROM person_passkeys k JOIN people p ON p.id = k.person_id
    WHERE k.credential_id = p_credential_id AND k.removed_at IS NULL AND p.removed_at IS NULL
  $$;--> statement-breakpoint

-- Who a link is for. No row for an unknown link or a removed person.
CREATE OR REPLACE FUNCTION riskbound_find_person_link(p_token_hash text)
  RETURNS TABLE (tenant_id uuid, person_id uuid, email text, name text, organisation text,
                 expires_at timestamp with time zone, used_at timestamp with time zone)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT t.tenant_id, t.person_id, p.email, p.name, o.name, t.expires_at, t.used_at
    FROM person_tokens t
    JOIN people p ON p.id = t.person_id
    JOIN tenants o ON o.id = t.tenant_id
    WHERE t.token_hash = p_token_hash AND t.kind = 'link' AND p.removed_at IS NULL
  $$;--> statement-breakpoint

-- The live session behind a dashboard token, by its SHA-256, with the
-- person as they are now. No row once it has run out, was ended, or its
-- person was removed.
CREATE OR REPLACE FUNCTION riskbound_find_person_session(p_token_hash text, p_now timestamp with time zone)
  RETURNS TABLE (id uuid, tenant_id uuid, person_id uuid, email text, name text, role text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT s.id, s.tenant_id, s.person_id, p.email, p.name, s.role
    FROM person_sessions s JOIN people p ON p.id = s.person_id
    WHERE s.token_hash = p_token_hash AND s.revoked_at IS NULL AND s.expires_at > p_now
      AND p.removed_at IS NULL
  $$;--> statement-breakpoint

-- The key that signs a sign-in challenge, so that a challenge needs no row
-- until it is used. Made the first time it is asked for, and the same for
-- every API process after that. It signs challenges and nothing else: with
-- it and no passkey, nobody signs in.
CREATE TABLE IF NOT EXISTS site.signin_secret (
  "one" boolean PRIMARY KEY DEFAULT true CHECK ("one"),
  "secret" text NOT NULL
);--> statement-breakpoint
CREATE OR REPLACE FUNCTION riskbound_signin_secret()
  RETURNS text
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = site, public, pg_temp
  AS $$
    INSERT INTO site.signin_secret (secret)
    VALUES (replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
    ON CONFLICT (one) DO NOTHING;
    SELECT secret FROM site.signin_secret
  $$;--> statement-breakpoint

REVOKE ALL ON FUNCTION riskbound_find_person_passkey(text), riskbound_find_person_link(text),
  riskbound_find_person_session(text, timestamp with time zone),
  riskbound_signin_secret() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION riskbound_find_person_passkey(text), riskbound_find_person_link(text),
  riskbound_find_person_session(text, timestamp with time zone),
  riskbound_signin_secret() TO riskbound_app;
