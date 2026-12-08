-- Alerts (docs/adr/0030): something a person should look at, raised from
-- decisions and events that are already recorded.

-- An organisation's own rules. No row means the defaults.
CREATE TABLE "alert_settings" (
  "tenant_id" uuid PRIMARY KEY REFERENCES "tenants"("id"),
  "rules" jsonb NOT NULL,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);--> statement-breakpoint

-- agent_key is the empty string for an alert about the whole organisation,
-- so the index below can hold one open alert for each kind and agent.
CREATE TABLE "alerts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id"),
  "kind" text NOT NULL,
  "agent_key" text NOT NULL DEFAULT '',
  "status" text NOT NULL DEFAULT 'open',
  "summary" text NOT NULL,
  "detail" jsonb NOT NULL,
  "decision_id" uuid,
  "occurrences" integer NOT NULL DEFAULT 1,
  "first_seen_at" timestamp with time zone NOT NULL,
  "last_seen_at" timestamp with time zone NOT NULL,
  "resolved_at" timestamp with time zone,
  "resolved_by" text,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "alerts_status_ck" CHECK ("status" IN ('open', 'resolved'))
);--> statement-breakpoint

CREATE UNIQUE INDEX "alerts_open_uq" ON "alerts" ("tenant_id", "kind", "agent_key") WHERE "status" = 'open';--> statement-breakpoint
CREATE INDEX "alerts_tenant_seen_idx" ON "alerts" ("tenant_id", "last_seen_at");--> statement-breakpoint

SELECT riskbound_secure_tenant_table('alert_settings');--> statement-breakpoint
SELECT riskbound_secure_tenant_table('alerts');
