CREATE TABLE "evidence_seal_status" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"last_attempt_at" timestamp with time zone,
	"last_success_at" timestamp with time zone,
	"failures" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"next_attempt_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "evidence_seals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"first_seq" bigint NOT NULL,
	"last_seq" bigint NOT NULL,
	"event_count" integer NOT NULL,
	"prev_hash" text NOT NULL,
	"last_hash" text NOT NULL,
	"store" text NOT NULL,
	"location" text NOT NULL,
	"object_key" text NOT NULL,
	"version_id" text NOT NULL,
	"checksum_sha256" text NOT NULL,
	"retain_until" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "evidence_seal_status" ADD CONSTRAINT "evidence_seal_status_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evidence_seals" ADD CONSTRAINT "evidence_seals_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "evidence_seals_tenant_first_uq" ON "evidence_seals" USING btree ("tenant_id","first_seq");--> statement-breakpoint
CREATE UNIQUE INDEX "evidence_seals_tenant_last_uq" ON "evidence_seals" USING btree ("tenant_id","last_seq");