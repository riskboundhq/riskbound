-- The tools each agent is offered, and which of them a person has approved
-- (docs/adr/0038). A tool's definition is what the model reads to decide
-- when and how to call it. A tool server can change it after a person
-- looked, so the gateway reports a hash of each definition and Riskbound
-- remembers which hash was approved.

-- Off for every organisation, so nothing that works today stops working.
ALTER TABLE "tenants" ADD COLUMN "approved_tools_only" boolean NOT NULL DEFAULT false;--> statement-breakpoint

CREATE TABLE "agent_tools" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id"),
  "agent_key" text NOT NULL,
  -- The tool server's own name, as it gives it.
  "server" text NOT NULL,
  "tool" text NOT NULL,
  -- SHA-256 of the definition as last seen: name, description and schemas.
  "seen_hash" text NOT NULL,
  -- The hash a person approved. Null until someone has.
  "approved_hash" text,
  -- What screening found in the description, as codes. Never the text.
  "findings" jsonb NOT NULL DEFAULT '[]',
  "first_seen_at" timestamp with time zone NOT NULL DEFAULT now(),
  "last_seen_at" timestamp with time zone NOT NULL DEFAULT now(),
  -- When the definition last changed after it was first seen.
  "changed_at" timestamp with time zone,
  "approved_at" timestamp with time zone,
  "approved_by" text
);--> statement-breakpoint
CREATE UNIQUE INDEX "agent_tools_uq" ON "agent_tools" ("tenant_id", "agent_key", "server", "tool");--> statement-breakpoint

SELECT riskbound_secure_tenant_table('agent_tools');
