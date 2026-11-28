-- Slim stored tracker snapshots and prune operational logs so Postgres does not keep growing.
-- Tracker history (scores + completion) is kept. Progress photos are not touched.
-- Notification retention is 45 days because WhatsApp caps only count the current month.
-- Existing rows are compacted in batches via compact_existing_tracker_snapshots().

CREATE OR REPLACE FUNCTION public.compact_tracker_snapshot(snapshot jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT CASE
    WHEN snapshot IS NULL OR jsonb_typeof(snapshot->'items') IS DISTINCT FROM 'array' THEN snapshot
    ELSE jsonb_set(
      snapshot,
      '{items}',
      COALESCE(
        (
          SELECT jsonb_agg(
            CASE
              WHEN item->>'type' = 'workout'
                AND jsonb_typeof(item->'phases') = 'array'
                AND jsonb_array_length(item->'phases') > 0
              THEN item - 'exercises'
              ELSE item
            END
            ORDER BY ord
          )
          FROM jsonb_array_elements(snapshot->'items') WITH ORDINALITY AS t(item, ord)
        ),
        '[]'::jsonb
      )
    )
  END;
$$;

CREATE OR REPLACE FUNCTION public.compact_existing_tracker_snapshots(p_limit integer DEFAULT 250)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_updated integer := 0;
BEGIN
  WITH due AS (
    SELECT id
    FROM public.daily_tracker_days
    WHERE snapshot IS NOT NULL
      AND jsonb_typeof(snapshot->'items') = 'array'
      AND EXISTS (
        SELECT 1
        FROM jsonb_array_elements(snapshot->'items') AS item
        WHERE item->>'type' = 'workout'
          AND item ? 'exercises'
          AND jsonb_typeof(item->'phases') = 'array'
          AND jsonb_array_length(item->'phases') > 0
      )
    LIMIT LEAST(GREATEST(p_limit, 1), 500)
  )
  UPDATE public.daily_tracker_days d
  SET snapshot = public.compact_tracker_snapshot(d.snapshot)
  FROM due
  WHERE d.id = due.id;
  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated;
END;
$$;

CREATE OR REPLACE FUNCTION public.prune_operational_logs()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, cron, pg_temp
AS $$
DECLARE
  v_jobs integer := 0;
  v_events integer := 0;
  v_cron integer := 0;
BEGIN
  DELETE FROM public.notification_jobs j
  WHERE COALESCE(j.sent_at, j.created_at) < now() - interval '45 days'
    AND j.state IN ('sent', 'delivered', 'cancelled', 'dead_letter');
  GET DIAGNOSTICS v_jobs = ROW_COUNT;

  DELETE FROM public.notification_events e
  WHERE e.created_at < now() - interval '45 days'
    AND NOT EXISTS (
      SELECT 1
      FROM public.notification_jobs j
      WHERE j.event_id = e.id
        AND (
          j.state IN ('queued', 'claimed', 'failed')
          OR COALESCE(j.sent_at, j.created_at) >= now() - interval '45 days'
        )
    );
  GET DIAGNOSTICS v_events = ROW_COUNT;

  DELETE FROM cron.job_run_details
  WHERE COALESCE(end_time, start_time) < now() - interval '14 days';
  GET DIAGNOSTICS v_cron = ROW_COUNT;

  RETURN jsonb_build_object(
    'notification_jobs_deleted', v_jobs,
    'notification_events_deleted', v_events,
    'cron_run_details_deleted', v_cron
  );
END;
$$;

REVOKE ALL ON FUNCTION public.compact_tracker_snapshot(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.compact_existing_tracker_snapshots(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.prune_operational_logs() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.compact_tracker_snapshot(jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.compact_existing_tracker_snapshots(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.prune_operational_logs() TO service_role;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'prune-operational-logs') THEN
    PERFORM cron.schedule(
      'prune-operational-logs',
      '30 18 * * *',
      'select public.prune_operational_logs()'
    );
  END IF;
END $$;
