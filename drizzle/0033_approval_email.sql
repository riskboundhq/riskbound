-- Who is emailed when an action waits for a person (docs/adr/0035). One row
-- for an organisation that has changed the setting; no row means the email
-- is on and goes to the address the organisation's invite was sent to.
CREATE TABLE "approval_settings" (
  "tenant_id" uuid PRIMARY KEY REFERENCES "tenants"("id"),
  -- Whether a held action is emailed, where the server has a receiver that
  -- sends email.
  "email_enabled" boolean NOT NULL DEFAULT true,
  -- Who it is emailed to. Empty means the address the invite was sent to.
  "email_to" text[] NOT NULL DEFAULT '{}',
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);--> statement-breakpoint

SELECT riskbound_secure_tenant_table('approval_settings');
