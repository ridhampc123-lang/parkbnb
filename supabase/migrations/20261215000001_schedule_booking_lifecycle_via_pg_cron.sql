DO $$
DECLARE
  lifecycle_job_name constant text := 'parkbnb-booking-lifecycle-every-five-minutes';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron')
     OR NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net') THEN
    RAISE EXCEPTION 'Enable the Supabase pg_cron and pg_net extensions before applying this migration';
  END IF;

  IF to_regclass('vault.decrypted_secrets') IS NULL THEN
    RAISE EXCEPTION 'Enable Supabase Vault before applying this migration';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM vault.decrypted_secrets WHERE name = 'parkbnb_app_url'
  ) OR NOT EXISTS (
    SELECT 1 FROM vault.decrypted_secrets WHERE name = 'parkbnb_cron_secret'
  ) THEN
    RAISE EXCEPTION 'Add parkbnb_app_url and parkbnb_cron_secret to Supabase Vault before applying this migration';
  END IF;

  PERFORM cron.unschedule(jobid)
  FROM cron.job
  WHERE jobname = lifecycle_job_name;

  PERFORM cron.schedule(
    lifecycle_job_name,
    '*/5 * * * *',
    $job$
      SELECT net.http_post(
        url := rtrim(
          (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'parkbnb_app_url' LIMIT 1),
          '/'
        ) || '/api/cron/checkout-monitor',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'Authorization', 'Bearer ' || (
            SELECT decrypted_secret
            FROM vault.decrypted_secrets
            WHERE name = 'parkbnb_cron_secret'
            LIMIT 1
          )
        ),
        body := jsonb_build_object(
          'source', 'supabase_pg_cron',
          'triggered_at', now()
        )
      );
    $job$
  );
END $$;
