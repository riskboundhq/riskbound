-- Billing (docs/adr/0051). On a hosted Riskbound an organisation can add
-- a way to pay, so checks past the free allowance are billed instead of
-- refused. The payment provider holds the card and the invoices; this
-- table holds only who the organisation is there and where it stands.
CREATE TABLE "billing_accounts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL UNIQUE REFERENCES "tenants"("id"),
  -- The organisation at the payment provider. No card, no address.
  "provider_customer_id" text,
  "provider_subscription_id" text,
  "status" text NOT NULL DEFAULT 'none' CHECK ("status" IN
    ('none', 'active', 'past_due', 'cancelled')),
  "current_period_end" timestamp with time zone,
  -- Checked actions up to this time have been reported for billing.
  "reported_through" timestamp with time zone,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);--> statement-breakpoint
CREATE UNIQUE INDEX "billing_accounts_customer_uq" ON "billing_accounts" ("provider_customer_id") WHERE "provider_customer_id" IS NOT NULL;--> statement-breakpoint
SELECT riskbound_secure_tenant_table('billing_accounts');--> statement-breakpoint

-- The payment provider's notice names its own customer, not a tenant.
-- This finds the tenant, and nothing else about it.
CREATE OR REPLACE FUNCTION riskbound_billing_tenant(p_customer text)
  RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT b.tenant_id FROM billing_accounts b WHERE b.provider_customer_id = p_customer
  $$;--> statement-breakpoint

-- The organisations whose usage is to be reported: those that pay.
CREATE OR REPLACE FUNCTION riskbound_billing_due()
  RETURNS TABLE (tenant_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT b.tenant_id FROM billing_accounts b
    WHERE b.status IN ('active', 'past_due') AND b.provider_customer_id IS NOT NULL
  $$;--> statement-breakpoint

REVOKE ALL ON FUNCTION riskbound_billing_tenant(text), riskbound_billing_due() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION riskbound_billing_tenant(text), riskbound_billing_due() TO riskbound_app;
