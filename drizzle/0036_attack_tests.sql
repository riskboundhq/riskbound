-- Attack tests (docs/adr/0039). Riskbound tries a fixed pack of known
-- attacks against an organisation's own live policy and setup, changes
-- nothing, and keeps the report: which checks passed, which failed, and
-- the rules that answered. Never the params of an action.
CREATE TABLE "attack_tests" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id"),
  "pack" text NOT NULL,
  "ran_at" timestamp with time zone NOT NULL DEFAULT now(),
  "ran_by" text NOT NULL,
  "passed" integer NOT NULL,
  "failed" integer NOT NULL,
  "not_run" integer NOT NULL,
  -- The checks and their outcomes.
  "report" jsonb NOT NULL,
  -- The server's signature over the report, when it has a signing key.
  "signature" jsonb,
  -- Set when the organisation chooses to show this report to others: a
  -- random id for the public link, and the name to show with it.
  "public_id" text UNIQUE,
  "public_name" text,
  "published_at" timestamp with time zone
);--> statement-breakpoint
CREATE INDEX "attack_tests_tenant_idx" ON "attack_tests" ("tenant_id", "ran_at");--> statement-breakpoint

SELECT riskbound_secure_tenant_table('attack_tests');--> statement-breakpoint

-- A published report, for anyone who holds its link. Only what the
-- organisation chose to show: its name, the totals, the checks and the
-- signature. No tenant id, and nothing for a report that is not published.
CREATE FUNCTION riskbound_published_attack_test(p_public_id text)
  RETURNS TABLE (public_name text, pack text, ran_at timestamp with time zone,
                 published_at timestamp with time zone, passed integer, failed integer,
                 not_run integer, report jsonb, signature jsonb)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT public_name, pack, ran_at, published_at, passed, failed, not_run, report, signature
    FROM attack_tests WHERE public_id = p_public_id AND published_at IS NOT NULL
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION riskbound_published_attack_test(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION riskbound_published_attack_test(text) TO riskbound_app;
