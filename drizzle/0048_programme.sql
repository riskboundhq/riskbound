-- The cover programme (docs/adr/0052). Off unless the operator of a
-- hosted Riskbound names a provider, a cap and the terms. An organisation
-- that holds a certificate and has a history joins by accepting the
-- terms, and puts a claim in from an incident.
CREATE TABLE "programme_enrolments" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id"),
  "status" text NOT NULL DEFAULT 'enrolled' CHECK ("status" IN ('enrolled', 'left')),
  -- What was agreed, as it stood when it was agreed.
  "provider" text NOT NULL,
  "terms_version" text NOT NULL,
  "terms_url" text NOT NULL,
  -- The most that can be approved in one year of the enrolment.
  "cap_minor" bigint NOT NULL CHECK ("cap_minor" > 0),
  "currency" text NOT NULL,
  "accepted_at" timestamp with time zone NOT NULL,
  "accepted_by" text NOT NULL,
  "left_at" timestamp with time zone,
  "left_by" text
);--> statement-breakpoint
-- One live enrolment for an organisation.
CREATE UNIQUE INDEX "programme_enrolments_live_uq" ON "programme_enrolments" ("tenant_id") WHERE "status" = 'enrolled';--> statement-breakpoint

CREATE TABLE "programme_claims" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id"),
  "enrolment_id" uuid NOT NULL REFERENCES "programme_enrolments"("id"),
  "incident_id" uuid NOT NULL REFERENCES "incidents"("id"),
  "amount_minor" bigint NOT NULL CHECK ("amount_minor" > 0),
  "currency" text NOT NULL,
  "status" text NOT NULL DEFAULT 'submitted' CHECK ("status" IN
    ('submitted', 'approved', 'declined', 'paid', 'withdrawn')),
  -- What the record showed when the claim was put in.
  "checks" jsonb NOT NULL,
  "submitted_at" timestamp with time zone NOT NULL,
  "submitted_by" text NOT NULL,
  -- The provider's decision, as the operator recorded it.
  "decided_minor" bigint CHECK ("decided_minor" >= 0),
  "decided_at" timestamp with time zone,
  "decided_by" text,
  "reason" text,
  "paid_at" timestamp with time zone
);--> statement-breakpoint
CREATE INDEX "programme_claims_tenant_idx" ON "programme_claims" ("tenant_id", "submitted_at");--> statement-breakpoint
-- An incident is claimed once while a claim on it is live.
CREATE UNIQUE INDEX "programme_claims_incident_uq" ON "programme_claims" ("incident_id") WHERE "status" IN ('submitted', 'approved', 'paid');--> statement-breakpoint

SELECT riskbound_secure_tenant_table('programme_enrolments');--> statement-breakpoint
SELECT riskbound_secure_tenant_table('programme_claims');--> statement-breakpoint

-- The operator's queue: every claim, newest first, with the name of the
-- organisation. It crosses tenants, so only the operator's route calls it.
CREATE OR REPLACE FUNCTION riskbound_programme_claims(p_limit integer)
  RETURNS TABLE (id uuid, tenant_id uuid, organisation text, incident_id uuid,
                 amount_minor bigint, currency text, status text, checks jsonb,
                 submitted_at timestamp with time zone, decided_minor bigint,
                 decided_at timestamp with time zone, reason text,
                 paid_at timestamp with time zone, cap_minor bigint)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT c.id, c.tenant_id, t.name, c.incident_id, c.amount_minor, c.currency,
           c.status, c.checks, c.submitted_at, c.decided_minor, c.decided_at,
           c.reason, c.paid_at, e.cap_minor
    FROM programme_claims c
    JOIN tenants t ON t.id = c.tenant_id
    JOIN programme_enrolments e ON e.id = c.enrolment_id
    ORDER BY c.submitted_at DESC
    LIMIT least(greatest(p_limit, 1), 500)
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION riskbound_programme_claims(integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION riskbound_programme_claims(integer) TO riskbound_app;
