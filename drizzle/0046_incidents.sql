-- Incidents (docs/adr/0050). When an agent's action goes wrong, the
-- decisions involved, the losses, what it cost to put right and what
-- people wrote down are kept together, and exported as one signed file.
CREATE TABLE "incidents" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id"),
  "title" text NOT NULL,
  -- A person's own words. Kept here only, never in the evidence log.
  "summary" text,
  "status" text NOT NULL DEFAULT 'open' CHECK ("status" IN ('open', 'closed')),
  "opened_at" timestamp with time zone NOT NULL DEFAULT now(),
  "opened_by" text NOT NULL,
  "closed_at" timestamp with time zone,
  "closed_by" text,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);--> statement-breakpoint
CREATE INDEX "incidents_tenant_time_idx" ON "incidents" ("tenant_id", "opened_at");--> statement-breakpoint

-- What is in an incident, in the order it was added: a decision, a
-- recorded loss, a cost of putting it right, or a note.
CREATE TABLE "incident_items" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id"),
  "incident_id" uuid NOT NULL REFERENCES "incidents"("id"),
  "kind" text NOT NULL CHECK ("kind" IN ('decision', 'loss', 'cost', 'note')),
  "decision_id" uuid REFERENCES "decisions"("id"),
  "loss_id" uuid REFERENCES "losses"("id"),
  -- For a cost: what it was for, and how much, in minor units.
  "cost_kind" text CHECK ("cost_kind" IN
    ('response', 'remediation', 'compensation', 'legal', 'other')),
  "amount_minor" bigint CHECK ("amount_minor" >= 0),
  "currency" text,
  -- A note, or what a cost was for. A person's own words.
  "text" text,
  "added_at" timestamp with time zone NOT NULL DEFAULT now(),
  "added_by" text NOT NULL
);--> statement-breakpoint
CREATE INDEX "incident_items_incident_idx" ON "incident_items" ("tenant_id", "incident_id", "added_at");--> statement-breakpoint
-- A decision or a loss is in an incident once.
CREATE UNIQUE INDEX "incident_items_decision_uq" ON "incident_items" ("incident_id", "decision_id") WHERE "decision_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "incident_items_loss_uq" ON "incident_items" ("incident_id", "loss_id") WHERE "loss_id" IS NOT NULL;--> statement-breakpoint

SELECT riskbound_secure_tenant_table('incidents');--> statement-breakpoint
SELECT riskbound_secure_tenant_table('incident_items');
