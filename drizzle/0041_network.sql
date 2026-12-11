-- Requirements and a listing (docs/adr/0045).
--
-- What an organisation requires of an outside agent before it admits it:
-- a fixed set of rules read against the agent's passport. One row for an
-- organisation. Published, the rules can be read by anyone who holds the
-- link, so a supplier can see what is asked of it.
CREATE TABLE "requirements" (
  "tenant_id" uuid PRIMARY KEY REFERENCES "tenants"("id"),
  -- The rules, by name. A rule that is absent asks nothing.
  "rules" jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- When on, a passport that does not meet the rules is not admitted.
  "enforce" boolean NOT NULL DEFAULT false,
  "public_id" text,
  -- The name shown with published rules. What the organisation typed.
  "public_name" text,
  "published_at" timestamp with time zone,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_by" text NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX "requirements_public_id_uq" ON "requirements" ("public_id");--> statement-breakpoint
SELECT riskbound_secure_tenant_table('requirements');--> statement-breakpoint

-- Published rules, for anyone who holds the link. The name, the rules and
-- when they last changed. No tenant id, and nothing when not published.
CREATE FUNCTION riskbound_published_requirements(p_public_id text)
  RETURNS TABLE (public_name text, rules jsonb, enforce boolean,
                 published_at timestamp with time zone,
                 updated_at timestamp with time zone)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT public_name, rules, enforce, published_at, updated_at
    FROM requirements WHERE public_id = p_public_id AND published_at IS NOT NULL
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION riskbound_published_requirements(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION riskbound_published_requirements(text) TO riskbound_app;--> statement-breakpoint

-- Why a passport was refused on the rules: the names of the rules it did
-- not meet.
ALTER TABLE "passports_seen" ADD COLUMN "unmet" jsonb;--> statement-breakpoint

-- A published attack test can also be listed: shown in a public list of
-- reports, not only to those who hold its link. Off unless the
-- organisation turns it on, and one report for an organisation at a time.
ALTER TABLE "attack_tests" ADD COLUMN "listed_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "attack_tests_one_listed_uq" ON "attack_tests" ("tenant_id")
  WHERE "listed_at" IS NOT NULL;--> statement-breakpoint

-- The list. Only what a published report already shows to anyone with its
-- link, plus whether the organisation's live policy is still the one that
-- was tested. No tenant id. Newest first, and at most 500.
CREATE FUNCTION riskbound_listed_attack_tests()
  RETURNS TABLE (public_id text, public_name text, pack text,
                 ran_at timestamp with time zone,
                 listed_at timestamp with time zone,
                 passed integer, failed integer, not_run integer,
                 policy_current boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT a.public_id, a.public_name, a.pack, a.ran_at, a.listed_at,
           a.passed, a.failed, a.not_run,
           coalesce((a.report->>'policyVersion')::int = (
             SELECT p.version FROM policies p
             WHERE p.tenant_id = a.tenant_id AND p.active
             LIMIT 1), false)
    FROM attack_tests a
    WHERE a.listed_at IS NOT NULL AND a.published_at IS NOT NULL
      AND a.public_id IS NOT NULL
    ORDER BY a.listed_at DESC
    LIMIT 500
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION riskbound_listed_attack_tests() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION riskbound_listed_attack_tests() TO riskbound_app;
