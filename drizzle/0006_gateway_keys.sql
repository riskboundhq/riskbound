CREATE TABLE "gateway_key_agents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"api_key_id" uuid NOT NULL,
	"agent_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "decisions" ADD COLUMN "gateway_key_id" uuid;--> statement-breakpoint
ALTER TABLE "gateway_key_agents" ADD CONSTRAINT "gateway_key_agents_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gateway_key_agents" ADD CONSTRAINT "gateway_key_agents_api_key_id_api_keys_id_fk" FOREIGN KEY ("api_key_id") REFERENCES "public"."api_keys"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "gateway_key_agents_key_agent_uq" ON "gateway_key_agents" USING btree ("api_key_id","agent_key");--> statement-breakpoint
CREATE INDEX "gateway_key_agents_tenant_key_idx" ON "gateway_key_agents" USING btree ("tenant_id","api_key_id");--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_gateway_key_id_api_keys_id_fk" FOREIGN KEY ("gateway_key_id") REFERENCES "public"."api_keys"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Before this migration any client could send via 'gateway'. Those claims
-- were never proven, so they become null (a direct call) here. The events
-- keep what the client said. decisions is a read model, so this is allowed;
-- events are not touched. See docs/adr/0012.
UPDATE "decisions" SET "via" = NULL WHERE "via" = 'gateway' AND "gateway_key_id" IS NULL;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_gateway_via_ck" CHECK ("decisions"."via" is distinct from 'gateway' or "decisions"."gateway_key_id" is not null);