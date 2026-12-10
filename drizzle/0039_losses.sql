-- What a failure cost (docs/adr/0043). A person records a loss an agent's
-- action caused: how much, how much came back, and which decision it was,
-- when there was one. Until now Riskbound held no loss data at all, so a
-- price could only be base rates times exposure.
CREATE TABLE "losses" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id"),
  -- The decision the loss came from. Null when the action never went
  -- through Riskbound, which is worth knowing in itself.
  "decision_id" uuid REFERENCES "decisions"("id"),
  -- What Riskbound had answered: allow, ask_human, dry_run or block. Null
  -- with no decision.
  "decision_outcome" text,
  "agent_key" text NOT NULL,
  "tool" text,
  "kind" text NOT NULL CHECK ("kind" IN
    ('wrong_amount', 'wrong_recipient', 'duplicate', 'should_not_have_run',
     'unauthorised', 'data', 'other')),
  -- What was lost, before anything came back, in minor units.
  "amount_minor" bigint NOT NULL CHECK ("amount_minor" >= 0),
  -- What was got back so far.
  "recovered_minor" bigint NOT NULL DEFAULT 0 CHECK ("recovered_minor" >= 0),
  "currency" text NOT NULL,
  "occurred_at" timestamp with time zone NOT NULL,
  -- Open while money may still come back. Closed when the figure is final.
  "status" text NOT NULL DEFAULT 'open' CHECK ("status" IN ('open', 'closed')),
  -- A person's own words. Kept here only, never in the evidence log.
  "note" text,
  "recorded_at" timestamp with time zone NOT NULL DEFAULT now(),
  "recorded_by" text NOT NULL,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  CHECK ("recovered_minor" <= "amount_minor")
);--> statement-breakpoint
CREATE INDEX "losses_tenant_time_idx" ON "losses" ("tenant_id", "occurred_at");--> statement-breakpoint
CREATE INDEX "losses_tenant_agent_idx" ON "losses" ("tenant_id", "agent_key");--> statement-breakpoint
SELECT riskbound_secure_tenant_table('losses');--> statement-breakpoint

-- A benchmark from pooled figures (docs/adr/0043). Off for every
-- organisation: only one that turned it on is counted, and only one that
-- turned it on may read it.
ALTER TABLE "tenants" ADD COLUMN "benchmark_opt_in" boolean NOT NULL DEFAULT false;--> statement-breakpoint

-- The pooled figures. It crosses tenants, so it returns only the middle
-- and the quartiles of each ratio, never a row about one organisation, and
-- nothing at all for a ratio fewer than five organisations have. An
-- organisation counts when it opted in and made at least 100 decisions in
-- the period. Each ratio is worked out inside one organisation first, in
-- its own main currency, so nothing is converted and no amount leaves.
CREATE OR REPLACE FUNCTION riskbound_benchmark(p_from timestamp with time zone,
                                               p_to timestamp with time zone)
  RETURNS TABLE (metric text, organisations integer, p25 double precision,
                 median double precision, p75 double precision)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    WITH d AS (
      SELECT x.tenant_id, x.outcome, x.status, x.amount_minor, x.currency
      FROM decisions x JOIN tenants t ON t.id = x.tenant_id
      WHERE t.benchmark_opt_in AND x.created_at >= p_from AND x.created_at < p_to
    ),
    main AS (
      -- The currency most of an organisation's money moved in.
      SELECT DISTINCT ON (tenant_id) tenant_id, currency
      FROM (
        SELECT tenant_id, currency, sum(amount_minor) AS moved FROM d
        WHERE currency IS NOT NULL AND amount_minor IS NOT NULL
          AND status IN ('allowed', 'approved', 'executed', 'failed')
        GROUP BY tenant_id, currency
      ) m ORDER BY tenant_id, moved DESC
    ),
    per AS (
      SELECT d.tenant_id,
        count(*) AS decisions,
        count(*) FILTER (WHERE d.outcome = 'block') AS blocked,
        count(*) FILTER (WHERE d.outcome = 'ask_human') AS held,
        count(*) FILTER (WHERE d.status IN ('allowed', 'approved', 'executed', 'failed')) AS ran,
        count(*) FILTER (WHERE d.status = 'failed') AS failed,
        coalesce(sum(d.amount_minor) FILTER (
          WHERE d.status IN ('allowed', 'approved', 'executed', 'failed')
            AND d.currency = main.currency), 0) AS moved
      FROM d LEFT JOIN main ON main.tenant_id = d.tenant_id
      GROUP BY d.tenant_id
      HAVING count(*) >= 100
    ),
    lost AS (
      SELECT l.tenant_id, count(*) AS losses,
        coalesce(sum(l.amount_minor - l.recovered_minor) FILTER (
          WHERE l.currency = main.currency), 0) AS net
      FROM losses l LEFT JOIN main ON main.tenant_id = l.tenant_id
      WHERE l.occurred_at >= p_from AND l.occurred_at < p_to
      GROUP BY l.tenant_id
    ),
    ratios AS (
      SELECT per.tenant_id,
        per.blocked::float / per.decisions AS blocked_share,
        per.held::float / per.decisions AS held_share,
        CASE WHEN per.ran > 0 THEN per.failed::float / per.ran END AS failed_share,
        CASE WHEN per.ran > 0
          THEN coalesce(lost.losses, 0)::float * 10000 / per.ran END AS losses_per_10k_actions,
        CASE WHEN per.moved > 0
          THEN coalesce(lost.net, 0)::float * 10000 / per.moved END AS loss_rate_bps
      FROM per LEFT JOIN lost ON lost.tenant_id = per.tenant_id
    ),
    long AS (
      SELECT 'blocked_share' AS metric, blocked_share AS v FROM ratios
      UNION ALL SELECT 'held_share', held_share FROM ratios
      UNION ALL SELECT 'failed_share', failed_share FROM ratios
      UNION ALL SELECT 'losses_per_10k_actions', losses_per_10k_actions FROM ratios
      UNION ALL SELECT 'loss_rate_bps', loss_rate_bps FROM ratios
    )
    SELECT metric, count(v)::int,
      percentile_cont(0.25) WITHIN GROUP (ORDER BY v),
      percentile_cont(0.5) WITHIN GROUP (ORDER BY v),
      percentile_cont(0.75) WITHIN GROUP (ORDER BY v)
    FROM long WHERE v IS NOT NULL
    GROUP BY metric
    HAVING count(v) >= 5
  $$;--> statement-breakpoint

REVOKE ALL ON FUNCTION riskbound_benchmark(timestamp with time zone, timestamp with time zone) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION riskbound_benchmark(timestamp with time zone, timestamp with time zone) TO riskbound_app;
