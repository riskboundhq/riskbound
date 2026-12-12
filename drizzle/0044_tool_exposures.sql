-- What an admin says a tool exposes (docs/adr/0047, addendum). A wrong
-- guess from a tool's name, or a caller that says too little, is corrected
-- here: what an admin sets for a tool is used for every decision on it,
-- above what the caller states.
CREATE TABLE "tool_exposures" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id"),
  -- The tool's name, as policy sees it.
  "tool" text NOT NULL,
  -- The kinds, as a JSON list of 'customer', 'public', 'money', 'data'.
  -- An empty list says the tool exposes nothing.
  "kinds" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "set_by" text NOT NULL,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);--> statement-breakpoint
CREATE UNIQUE INDEX "tool_exposures_tool_uq" ON "tool_exposures" ("tenant_id", "tool");--> statement-breakpoint

SELECT riskbound_secure_tenant_table('tool_exposures');--> statement-breakpoint
-- A setting that is taken away is deleted: the events keep its history.
GRANT DELETE ON tool_exposures TO riskbound_app;
