-- Drain remaining fat tracker snapshots in small hourly batches.
-- New writes are already compact; this only rewrites older rows.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'compact-tracker-snapshots') THEN
    PERFORM cron.schedule(
      'compact-tracker-snapshots',
      '15 * * * *',
      'select public.compact_existing_tracker_snapshots(250)'
    );
  END IF;
END $$;
