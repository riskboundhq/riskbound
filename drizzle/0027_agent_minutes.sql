-- Running totals for each agent, one row for each minute it acted in
-- (docs/adr/0032). A check reads these in place of adding up every earlier
-- decision: what the agent has spent today, and how many actions it made in
-- the last hour.
--
-- The database keeps them, with a trigger on decisions, so no code path can
-- change a decision and leave the totals behind.

-- Nothing may write a decision between the totals being filled in and the
-- trigger taking over. Held until this migration commits.
LOCK TABLE "decisions" IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint

CREATE TABLE "agent_minutes" (
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id"),
  "agent_id" uuid NOT NULL REFERENCES "agents"("id"),
  "minute" timestamp with time zone NOT NULL,
  -- Every decision made for the agent in this minute, whatever the outcome.
  "attempts" integer NOT NULL DEFAULT 0,
  -- The amounts of this minute's decisions that count against the daily cap.
  "spent_minor" bigint NOT NULL DEFAULT 0,
  PRIMARY KEY ("tenant_id", "agent_id", "minute")
);--> statement-breakpoint

SELECT riskbound_secure_tenant_table('agent_minutes');--> statement-breakpoint

-- The statuses that count against the daily cap. The same list as COUNTED in
-- src/modules/limits/spend.ts; test/agent-minutes.spec.ts holds them equal.
CREATE FUNCTION riskbound_spend_counts(status text)
  RETURNS boolean
  LANGUAGE sql IMMUTABLE
  AS $$ SELECT status IN ('allowed', 'pending_approval', 'approved', 'executed') $$;--> statement-breakpoint

-- Runs as the owner, because it must work whoever changed the decision and
-- it removes old rows, which the API may not. It touches only the rows of
-- the decision's own tenant and agent.
CREATE FUNCTION riskbound_tally_decision()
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
  RETURN NULL;
END
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION riskbound_tally_decision() FROM PUBLIC;--> statement-breakpoint

-- The totals for decisions that are already there.
INSERT INTO "agent_minutes" ("tenant_id", "agent_id", "minute", "attempts", "spent_minor")
SELECT "tenant_id", "agent_id", date_trunc('minute', "created_at"), count(*),
  coalesce(sum("amount_minor") FILTER (WHERE riskbound_spend_counts("status")), 0)
FROM "decisions"
WHERE "agent_id" IS NOT NULL AND "created_at" >= now() - interval '2 days'
GROUP BY 1, 2, 3;--> statement-breakpoint

CREATE TRIGGER "decisions_tally"
  AFTER INSERT OR UPDATE OF "status" ON "decisions"
  FOR EACH ROW EXECUTE FUNCTION riskbound_tally_decision();--> statement-breakpoint

-- The index migration 0026 added for the old sum. Nothing reads it now.
DROP INDEX IF EXISTS "decisions_spend_amount_idx";
