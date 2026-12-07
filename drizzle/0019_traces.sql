-- Traces (docs/adr/0029): the steps of one agent run, as the agent or the
-- gateway reports them, tied to the decisions made in that run.

ALTER TABLE "decisions" ADD COLUMN "run_id" uuid;--> statement-breakpoint
ALTER TABLE "decisions" ADD COLUMN "step_id" text;--> statement-breakpoint
CREATE INDEX "decisions_run_idx" ON "decisions" ("tenant_id", "run_id") WHERE "run_id" IS NOT NULL;--> statement-breakpoint

CREATE TABLE "runs" (
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id"),
  "id" uuid NOT NULL,
  "agent_key" text NOT NULL,
  "name" text,
  "status" text NOT NULL DEFAULT 'open',
  "started_at" timestamp with time zone NOT NULL,
  "ended_at" timestamp with time zone,
  "step_count" integer NOT NULL DEFAULT 0,
  "digest" text,
  "closed_event_seq" bigint,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "runs_pk" PRIMARY KEY ("tenant_id", "id")
);--> statement-breakpoint
CREATE INDEX "runs_tenant_started_idx" ON "runs" ("tenant_id", "started_at" DESC);--> statement-breakpoint
CREATE INDEX "runs_tenant_agent_idx" ON "runs" ("tenant_id", "agent_key", "started_at" DESC);--> statement-breakpoint

CREATE TABLE "run_steps" (
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id"),
  "run_id" uuid NOT NULL,
  "id" text NOT NULL,
  "parent_id" text,
  "seq" integer NOT NULL,
  "kind" text NOT NULL,
  "name" text NOT NULL,
  "status" text NOT NULL,
  "started_at" timestamp with time zone NOT NULL,
  "ended_at" timestamp with time zone NOT NULL,
  "attrs" jsonb NOT NULL DEFAULT '{}',
  "io" jsonb NOT NULL DEFAULT '[]',
  "source" text NOT NULL,
  "api_key_id" uuid NOT NULL,
  "received_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "run_steps_pk" PRIMARY KEY ("tenant_id", "run_id", "id"),
  CONSTRAINT "run_steps_run_fk" FOREIGN KEY ("tenant_id", "run_id") REFERENCES "runs"("tenant_id", "id")
);--> statement-breakpoint

SELECT riskbound_secure_tenant_table('runs');--> statement-breakpoint
SELECT riskbound_secure_tenant_table('run_steps');--> statement-breakpoint

-- A step is written once and never changed.
REVOKE UPDATE, DELETE ON "run_steps" FROM riskbound_app;
