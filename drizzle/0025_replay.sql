-- Policy replay (docs/adr/0031). Whether the caller of a decision said it
-- could do a dry run, so a policy can be replayed against the decision
-- later and offered the same choices. Null for decisions made before this.
ALTER TABLE "decisions" ADD COLUMN "dry_run_supported" boolean;
