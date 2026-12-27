-- F-14: Schedule daily 30-day retention pruning for public.webhook_alerts_sent.
--
-- public.prune_webhook_alerts_sent(30) was created in
-- 20260805102938_retention_rate_limits_alerts_baseline.sql alongside
-- prune_satus_runs (03:00 UTC) and prune_e2e_health_log (03:05 UTC), but no
-- pg_cron job was ever registered for it.
--
-- Idempotent: skips scheduling if either the named job or any active pg_cron
-- job already invokes prune_webhook_alerts_sent(...).

BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM cron.job
    WHERE jobname = 'prune-webhook-alerts-sent-daily'
       OR (active AND command ~* '\yprune_webhook_alerts_sent\s*\(')
  ) THEN
    PERFORM cron.schedule(
      'prune-webhook-alerts-sent-daily',
      '10 3 * * *',
      $cron$select public.prune_webhook_alerts_sent(30);$cron$
    );
  END IF;
END $$;

COMMIT;
