-- A passport for an agent, and admitting an outside agent on one
-- (docs/adr/0041). A passport is a short signed statement, by this server,
-- of who runs an agent and what stands behind it. Another organisation on
-- the same server can ask for one before it lets the agent use its tools.

-- The public id an organisation's passports carry. Made the first time one
-- is asked for. It says nothing about the tenant's own id.
ALTER TABLE "tenants" ADD COLUMN "passport_org_id" text UNIQUE;--> statement-breakpoint
-- Whether this organisation admits outside agents on a passport: 'none', or
-- 'listed' for the organisations it has listed. Off by default.
ALTER TABLE "tenants" ADD COLUMN "admit_passports" text NOT NULL DEFAULT 'none'
  CHECK ("admit_passports" IN ('none', 'listed'));--> statement-breakpoint

-- The organisations whose agents are admitted, by their public id.
CREATE TABLE "admitted_orgs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id"),
  "org_id" text NOT NULL,
  -- What this organisation calls the other one. Its own note.
  "label" text NOT NULL,
  "added_at" timestamp with time zone NOT NULL DEFAULT now(),
  "added_by" text NOT NULL,
  "removed_at" timestamp with time zone
);--> statement-breakpoint
CREATE UNIQUE INDEX "admitted_orgs_uq" ON "admitted_orgs" ("tenant_id", "org_id") WHERE "removed_at" IS NULL;--> statement-breakpoint

-- Each passport shown to this organisation, once, with what was answered.
CREATE TABLE "passports_seen" (
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id"),
  "passport_id" text NOT NULL,
  "org_id" text NOT NULL,
  "org_name" text NOT NULL,
  "agent" text NOT NULL,
  "admitted" boolean NOT NULL,
  "reason" text,
  "first_seen_at" timestamp with time zone NOT NULL DEFAULT now(),
  "expires_at" timestamp with time zone NOT NULL,
  PRIMARY KEY ("tenant_id", "passport_id")
);--> statement-breakpoint
CREATE INDEX "passports_seen_time_idx" ON "passports_seen" ("tenant_id", "first_seen_at");--> statement-breakpoint

SELECT riskbound_secure_tenant_table('admitted_orgs');--> statement-breakpoint
SELECT riskbound_secure_tenant_table('passports_seen');--> statement-breakpoint

-- Whether the holder of a passport can still act, asked by the organisation
-- it is shown to. It crosses tenants, so it answers only two facts a
-- passport already implies: the holder's kill switch and the agent's status.
-- No row when the organisation or the agent is not known.
CREATE OR REPLACE FUNCTION riskbound_passport_holder(p_org_id text, p_agent text)
  RETURNS TABLE (kill_switch boolean, agent_status text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT t.kill_switch, a.status
    FROM tenants t JOIN agents a ON a.tenant_id = t.id
    WHERE t.passport_org_id = p_org_id AND a.key = p_agent
  $$;--> statement-breakpoint

REVOKE ALL ON FUNCTION riskbound_passport_holder(text, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION riskbound_passport_holder(text, text) TO riskbound_app;
