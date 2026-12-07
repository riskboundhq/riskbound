-- Stored text for traces (docs/adr/0029, addendum). Off unless a tenant
-- turns it on. Text lives in its own table, with an expiry, so it can be
-- emptied without touching the steps or the evidence log.

-- What content screening found in the texts a step sent (ADR 0027).
ALTER TABLE "run_steps" ADD COLUMN "screening" jsonb;--> statement-breakpoint

CREATE TABLE "trace_settings" (
  "tenant_id" uuid PRIMARY KEY REFERENCES "tenants"("id"),
  "content_mode" text NOT NULL DEFAULT 'none',
  "content_retention_days" integer NOT NULL DEFAULT 7,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);--> statement-breakpoint

CREATE TABLE "run_step_content" (
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id"),
  "run_id" uuid NOT NULL,
  "step_id" text NOT NULL,
  "name" text NOT NULL,
  "body" text NOT NULL,
  "chars" integer NOT NULL,
  "sha256" text NOT NULL,
  "truncated" boolean NOT NULL DEFAULT false,
  "expires_at" timestamp with time zone NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "run_step_content_pk" PRIMARY KEY ("tenant_id", "run_id", "step_id", "name"),
  CONSTRAINT "run_step_content_step_fk" FOREIGN KEY ("tenant_id", "run_id", "step_id")
    REFERENCES "run_steps"("tenant_id", "run_id", "id")
);--> statement-breakpoint
CREATE INDEX "run_step_content_expires_idx" ON "run_step_content" ("expires_at");--> statement-breakpoint

SELECT riskbound_secure_tenant_table('trace_settings');--> statement-breakpoint
SELECT riskbound_secure_tenant_table('run_step_content');--> statement-breakpoint

-- Stored text is written once, and deleted when a tenant turns storing off.
REVOKE UPDATE ON "run_step_content" FROM riskbound_app;--> statement-breakpoint
GRANT DELETE ON "run_step_content" TO riskbound_app;--> statement-breakpoint

-- Deletes stored text past its expiry, for every tenant. It runs as the
-- owner because the purge has no tenant in scope, and it can do nothing
-- else: it takes a time and returns a count.
CREATE OR REPLACE FUNCTION riskbound_purge_trace_content(cutoff timestamptz)
  RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
DECLARE
  removed integer;
BEGIN
  DELETE FROM run_step_content WHERE expires_at <= cutoff;
  GET DIAGNOSTICS removed = ROW_COUNT;
  RETURN removed;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION riskbound_purge_trace_content(timestamptz) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION riskbound_purge_trace_content(timestamptz) TO riskbound_app;
