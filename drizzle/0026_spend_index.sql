-- Every check adds up what the agent has spent so far today. This index
-- holds only decisions that carry an amount, with the amount and the status
-- in it, so that sum reads the index and not the rows (docs/benchmark.md).
CREATE INDEX IF NOT EXISTS "decisions_spend_amount_idx"
  ON "decisions" ("tenant_id", "agent_id", "created_at")
  INCLUDE ("amount_minor", "status")
  WHERE "amount_minor" IS NOT NULL;
