ALTER TABLE "events" ADD COLUMN "signature" text;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "signing_key_id" text;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "signature_alg" text;