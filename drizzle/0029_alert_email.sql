-- Where an organisation's alert emails go, and whether they go at all
-- (docs/adr/0030, second addendum). Read only where the operator has set a
-- receiver that sends the email.
--
-- An organisation may set this before it changes any rule, so a row no
-- longer needs rules.
ALTER TABLE "alert_settings" ALTER COLUMN "rules" SET DEFAULT '{}'::jsonb;--> statement-breakpoint
ALTER TABLE "alert_settings" ADD COLUMN "email_enabled" boolean NOT NULL DEFAULT true;--> statement-breakpoint
-- Empty means the address the organisation's invite was sent to.
ALTER TABLE "alert_settings" ADD COLUMN "email_to" text[] NOT NULL DEFAULT '{}';
