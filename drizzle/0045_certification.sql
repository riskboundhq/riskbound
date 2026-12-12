-- Riskbound Certified (docs/adr/0049). An organisation that meets a
-- published standard holds a certificate with a public page. The standard
-- is checked again and again: a certificate lapses when a criterion stops
-- holding and is restored when all hold again.
CREATE TABLE "certificates" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id"),
  -- The id in the public link. Random, and it says nothing of the tenant.
  "public_id" text NOT NULL UNIQUE,
  -- The name the organisation chose, and the domain of the address of the
  -- person who asked for the certificate.
  "name" text NOT NULL,
  "domain" text NOT NULL,
  "standard" text NOT NULL,
  -- What was true when it was issued, and the signature over it.
  "statement" jsonb NOT NULL,
  "signature" jsonb NOT NULL,
  "issued_at" timestamp with time zone NOT NULL DEFAULT now(),
  "issued_by" text NOT NULL,
  -- What the last check found: 'certified' or 'lapsed', when, and the ids
  -- of the criteria that did not hold.
  "status" text NOT NULL DEFAULT 'certified' CHECK ("status" IN ('certified', 'lapsed')),
  "checked_at" timestamp with time zone NOT NULL DEFAULT now(),
  "failing" jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- Set while the organisation has it in the public directory.
  "listed_at" timestamp with time zone,
  -- A certificate is withdrawn, not deleted. Its link then stops working.
  "withdrawn_at" timestamp with time zone
);--> statement-breakpoint
-- One live certificate for an organisation.
CREATE UNIQUE INDEX "certificates_live_uq" ON "certificates" ("tenant_id") WHERE "withdrawn_at" IS NULL;--> statement-breakpoint

SELECT riskbound_secure_tenant_table('certificates');--> statement-breakpoint

-- A live certificate by its public id, for the public page. It runs before
-- the tenant is known. It returns the tenant so the standard can be
-- checked again in that tenant's own scope; the tenant id is never sent on.
CREATE FUNCTION riskbound_find_certificate(p_public_id text)
  RETURNS TABLE (id uuid, tenant_id uuid, public_id text, name text, domain text,
                 standard text, statement jsonb, signature jsonb,
                 issued_at timestamp with time zone, status text,
                 checked_at timestamp with time zone, failing jsonb,
                 listed_at timestamp with time zone)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT c.id, c.tenant_id, c.public_id, c.name, c.domain, c.standard, c.statement,
           c.signature, c.issued_at, c.status, c.checked_at, c.failing, c.listed_at
    FROM certificates c
    WHERE c.public_id = p_public_id AND c.withdrawn_at IS NULL
  $$;--> statement-breakpoint

-- The certificates in the public directory, newest first, at most 500.
CREATE FUNCTION riskbound_listed_certificates()
  RETURNS TABLE (id uuid, tenant_id uuid, public_id text, name text, domain text,
                 standard text, issued_at timestamp with time zone, status text,
                 checked_at timestamp with time zone)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT c.id, c.tenant_id, c.public_id, c.name, c.domain, c.standard, c.issued_at,
           c.status, c.checked_at
    FROM certificates c
    WHERE c.listed_at IS NOT NULL AND c.withdrawn_at IS NULL
    ORDER BY c.issued_at DESC
    LIMIT 500
  $$;--> statement-breakpoint

REVOKE ALL ON FUNCTION riskbound_find_certificate(text), riskbound_listed_certificates() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION riskbound_find_certificate(text), riskbound_listed_certificates() TO riskbound_app;
