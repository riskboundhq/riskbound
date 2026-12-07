-- Traces, second slice (docs/adr/0029, addendum): runs that never end are
-- closed, and steps are deleted after a retention period.

-- When a run's steps were deleted. Its seal stays in the evidence log.
ALTER TABLE "runs" ADD COLUMN "purged_at" timestamp with time zone;--> statement-breakpoint

-- Open runs that have had no step since `cutoff`, for every tenant. The
-- sweep has no tenant in scope, so it asks through a function that returns
-- only ids. Each run is then closed inside its own tenant.
CREATE FUNCTION riskbound_stale_open_runs(cutoff timestamptz, max_rows integer)
  RETURNS TABLE (tenant_id uuid, id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT r.tenant_id, r.id FROM runs r
    WHERE r.status = 'open' AND r.created_at < cutoff
      AND NOT EXISTS (
        SELECT 1 FROM run_steps s
        WHERE s.tenant_id = r.tenant_id AND s.run_id = r.id AND s.received_at >= cutoff
      )
    ORDER BY r.created_at
    LIMIT max_rows
  $$;--> statement-breakpoint

-- Deletes the steps, and any text kept for them, of closed runs that ended
-- before `cutoff`, for every tenant. Marks each run as purged. It takes a
-- time and a limit and returns a count, and can do nothing else.
CREATE FUNCTION riskbound_purge_trace_steps(cutoff timestamptz, max_runs integer)
  RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
DECLARE
  purged integer := 0;
  r record;
BEGIN
  FOR r IN
    SELECT tenant_id, id FROM runs
    WHERE status <> 'open' AND ended_at < cutoff AND purged_at IS NULL
    ORDER BY ended_at
    LIMIT max_runs
    FOR UPDATE SKIP LOCKED
  LOOP
    DELETE FROM run_step_content WHERE tenant_id = r.tenant_id AND run_id = r.id;
    DELETE FROM run_steps WHERE tenant_id = r.tenant_id AND run_id = r.id;
    UPDATE runs SET purged_at = now() WHERE tenant_id = r.tenant_id AND id = r.id;
    purged := purged + 1;
  END LOOP;
  RETURN purged;
END
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION riskbound_stale_open_runs(timestamptz, integer), riskbound_purge_trace_steps(timestamptz, integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION riskbound_stale_open_runs(timestamptz, integer), riskbound_purge_trace_steps(timestamptz, integer) TO riskbound_app;
