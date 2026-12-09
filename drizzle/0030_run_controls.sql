-- Run-level controls (docs/adr/0033): a budget for one run of an agent, and
-- a way to stop one run without stopping the agent.
--
-- A run is counted from the decisions made in it, which Riskbound saw
-- itself, and never from the trace steps an agent reports.

LOCK TABLE "decisions" IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint

-- The budget for each run of an agent. NULL means no limit.
ALTER TABLE "agents" ADD COLUMN "run_max_actions" integer;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "run_max_spend_minor" bigint;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "run_max_minutes" integer;--> statement-breakpoint

-- What the run had used when this decision was made, as the policy read it.
-- Kept so a replay sees the same numbers.
ALTER TABLE "decisions" ADD COLUMN "run_seen" jsonb;--> statement-breakpoint

-- Running totals for each agent in each run, kept by the trigger below.
CREATE TABLE "run_totals" (
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id"),
  "run_id" uuid NOT NULL,
  "agent_id" uuid NOT NULL REFERENCES "agents"("id"),
  -- The first and the latest decision of the agent in the run.
  "first_at" timestamp with time zone NOT NULL,
  "last_at" timestamp with time zone NOT NULL,
  -- Every decision made in the run, whatever the outcome.
  "actions" integer NOT NULL DEFAULT 0,
  -- The amounts that count, by the same rule as the daily cap.
  "spent_minor" bigint NOT NULL DEFAULT 0,
  PRIMARY KEY ("tenant_id", "run_id", "agent_id")
);--> statement-breakpoint
CREATE INDEX "run_totals_last_idx" ON "run_totals" ("tenant_id", "last_at");--> statement-breakpoint
SELECT riskbound_secure_tenant_table('run_totals');--> statement-breakpoint

-- A run a person stopped. Written once; a stopped run stays stopped.
CREATE TABLE "run_stops" (
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id"),
  "run_id" uuid NOT NULL,
  "stopped_at" timestamp with time zone NOT NULL,
  "stopped_by" text NOT NULL,
  "reason" text,
  PRIMARY KEY ("tenant_id", "run_id")
);--> statement-breakpoint
SELECT riskbound_secure_tenant_table('run_stops');--> statement-breakpoint

-- The same function as in migration 0027, which now also keeps run_totals.
CREATE OR REPLACE FUNCTION riskbound_tally_decision()
  RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
DECLARE
  attempts_delta integer := 0;
  spend_delta bigint := 0;
  was_new boolean;
BEGIN
  IF NEW.agent_id IS NULL THEN
    RETURN NULL;
  END IF;

  IF TG_OP = 'INSERT' THEN
    attempts_delta := 1;
    IF NEW.amount_minor IS NOT NULL AND riskbound_spend_counts(NEW.status) THEN
      spend_delta := NEW.amount_minor;
    END IF;
  ELSIF NEW.amount_minor IS NOT NULL THEN
    spend_delta := NEW.amount_minor
      * (riskbound_spend_counts(NEW.status)::int - riskbound_spend_counts(OLD.status)::int);
  END IF;

  IF attempts_delta = 0 AND spend_delta = 0 THEN
    RETURN NULL;
  END IF;

  -- Take the organisation's turn first: the same lock the evidence log takes
  -- a moment later in the same transaction. Writers to one organisation
  -- already go one at a time there, in the order they arrived. Without this
  -- they would meet on the row below instead, where waiting is not in
  -- order and a caller can be passed again and again.
  PERFORM 1 FROM tenants WHERE id = NEW.tenant_id FOR NO KEY UPDATE;

  INSERT INTO agent_minutes AS m (tenant_id, agent_id, minute, attempts, spent_minor)
  VALUES (NEW.tenant_id, NEW.agent_id, date_trunc('minute', NEW.created_at), attempts_delta, spend_delta)
  ON CONFLICT (tenant_id, agent_id, minute) DO UPDATE
    SET attempts = m.attempts + EXCLUDED.attempts,
        spent_minor = m.spent_minor + EXCLUDED.spent_minor
  RETURNING (xmax = 0) INTO was_new;

  -- Once for each new minute, drop the agent's rows that no check reads any
  -- more. A check looks back to the start of the day at most.
  IF TG_OP = 'INSERT' AND was_new THEN
    DELETE FROM agent_minutes
    WHERE tenant_id = NEW.tenant_id
      AND agent_id = NEW.agent_id
      AND minute < NEW.created_at - interval '2 days';
  END IF;

  IF NEW.run_id IS NULL THEN
    RETURN NULL;
  END IF;

  IF TG_OP = 'INSERT' THEN
    INSERT INTO run_totals AS t (tenant_id, run_id, agent_id, first_at, last_at, actions, spent_minor)
    VALUES (NEW.tenant_id, NEW.run_id, NEW.agent_id, NEW.created_at, NEW.created_at, 1, spend_delta)
    ON CONFLICT (tenant_id, run_id, agent_id) DO UPDATE
      SET actions = t.actions + 1,
          spent_minor = t.spent_minor + EXCLUDED.spent_minor,
          last_at = GREATEST(t.last_at, EXCLUDED.last_at)
    RETURNING (xmax = 0) INTO was_new;

    -- Once for each new run, drop a few of the organisation's runs that
    -- have been quiet for a week. A run that old starts its count again.
    IF was_new THEN
      DELETE FROM run_totals
      WHERE ctid IN (
        SELECT ctid FROM run_totals
        WHERE tenant_id = NEW.tenant_id
          AND last_at < NEW.created_at - interval '7 days'
        LIMIT 50
      );
    END IF;
  ELSE
    -- A decision changed status, such as an approval that was refused. If
    -- the run's row is gone, there is nothing left to correct.
    UPDATE run_totals
    SET spent_minor = spent_minor + spend_delta
    WHERE tenant_id = NEW.tenant_id
      AND run_id = NEW.run_id
      AND agent_id = NEW.agent_id;
  END IF;
  RETURN NULL;
END
$$;--> statement-breakpoint

-- The totals for runs that are already there.
INSERT INTO "run_totals" ("tenant_id", "run_id", "agent_id", "first_at", "last_at", "actions", "spent_minor")
SELECT "tenant_id", "run_id", "agent_id", min("created_at"), max("created_at"), count(*),
  coalesce(sum("amount_minor") FILTER (WHERE riskbound_spend_counts("status")), 0)
FROM "decisions"
WHERE "agent_id" IS NOT NULL AND "run_id" IS NOT NULL
  AND "created_at" >= now() - interval '7 days'
GROUP BY 1, 2, 3;
