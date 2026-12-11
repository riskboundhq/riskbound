-- Cover and claims (docs/adr/0044). Enterprise: only ee/ code reads these
-- tables, but every database has them, like the other Enterprise tables
-- (docs/adr/0018).
--
-- A cover is the terms of one guarantee on one action of one agent, as a
-- partner outside Riskbound agreed them. Riskbound does not give the
-- guarantee and does not check that the partner did: a person states it.
CREATE TABLE "insure_covers" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id"),
  "name" text NOT NULL,
  -- Who gives the guarantee, and their own number for it. Words a person
  -- typed, never checked.
  "provider" text NOT NULL,
  "provider_reference" text,
  -- The one action it is about.
  "agent_key" text NOT NULL,
  "tool" text NOT NULL,
  "currency" text NOT NULL,
  -- The most paid for one action, and for the whole term, in minor units.
  "per_action_limit_minor" bigint NOT NULL CHECK ("per_action_limit_minor" > 0),
  "term_limit_minor" bigint NOT NULL,
  -- The part of each loss the organisation keeps.
  "excess_minor" bigint NOT NULL DEFAULT 0 CHECK ("excess_minor" >= 0),
  -- The fee, as a share of the value guaranteed, in hundredths of a percent.
  "fee_bps" integer NOT NULL CHECK ("fee_bps" >= 0 AND "fee_bps" <= 10000),
  -- Conditions the record can show.
  "requires_proven_agent" boolean NOT NULL DEFAULT false,
  "requires_gateway" boolean NOT NULL DEFAULT false,
  -- How many days after the action a claim may be opened.
  "claim_days" integer NOT NULL DEFAULT 90 CHECK ("claim_days" >= 1 AND "claim_days" <= 730),
  "starts_at" timestamp with time zone NOT NULL,
  "ends_at" timestamp with time zone NOT NULL,
  "status" text NOT NULL DEFAULT 'draft' CHECK ("status" IN ('draft', 'active', 'ended')),
  -- SHA-256 of the terms as they were when the cover came into force.
  "terms_digest" text,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "created_by" text NOT NULL,
  "activated_at" timestamp with time zone,
  "activated_by" text,
  "ended_at" timestamp with time zone,
  "ended_by" text,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  CHECK ("ends_at" > "starts_at"),
  CHECK ("term_limit_minor" >= "per_action_limit_minor")
);--> statement-breakpoint
CREATE INDEX "insure_covers_tenant_action_idx" ON "insure_covers" ("tenant_id", "agent_key", "tool");--> statement-breakpoint
SELECT riskbound_secure_tenant_table('insure_covers');--> statement-breakpoint

-- A claim on a cover, for one recorded loss that came from one decision.
-- The checks are worked out from the record. The answer is the partner's:
-- a person records it here.
CREATE TABLE "insure_claims" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id"),
  "cover_id" uuid NOT NULL REFERENCES "insure_covers"("id"),
  "loss_id" uuid NOT NULL REFERENCES "losses"("id"),
  "decision_id" uuid NOT NULL REFERENCES "decisions"("id"),
  "status" text NOT NULL DEFAULT 'open' CHECK ("status" IN
    ('open', 'submitted', 'accepted', 'declined', 'paid', 'withdrawn')),
  -- What the checks said when the claim was opened, and again when it was
  -- sent. Each is {check, passed, detail}.
  "checks" jsonb NOT NULL,
  "supported" boolean NOT NULL,
  "currency" text NOT NULL,
  -- What the terms give for this loss. Zero when a check fails.
  "claimed_minor" bigint NOT NULL CHECK ("claimed_minor" >= 0),
  -- What the partner agreed, and what was paid.
  "agreed_minor" bigint CHECK ("agreed_minor" >= 0),
  "paid_minor" bigint CHECK ("paid_minor" >= 0),
  -- The partner's own number for the claim.
  "provider_reference" text,
  -- A person's own words. Kept here only, never in the evidence log.
  "note" text,
  "opened_at" timestamp with time zone NOT NULL DEFAULT now(),
  "opened_by" text NOT NULL,
  "submitted_at" timestamp with time zone,
  "submitted_by" text,
  "decided_at" timestamp with time zone,
  "decided_by" text,
  "paid_at" timestamp with time zone,
  "paid_by" text,
  "withdrawn_at" timestamp with time zone,
  "withdrawn_by" text,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);--> statement-breakpoint
-- One live claim for a loss. A withdrawn or declined one does not stand in
-- the way of another.
CREATE UNIQUE INDEX "insure_claims_loss_live_uq" ON "insure_claims" ("tenant_id", "loss_id")
  WHERE "status" NOT IN ('withdrawn', 'declined');--> statement-breakpoint
CREATE INDEX "insure_claims_tenant_cover_idx" ON "insure_claims" ("tenant_id", "cover_id");--> statement-breakpoint
SELECT riskbound_secure_tenant_table('insure_claims');
