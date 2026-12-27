-- Manual-only rollback (down) for supabase/migrations/20261227101511_schedule_prune_webhook_alerts_sent.sql.
-- NOT applied automatically by the Supabase CLI (which only discovers supabase/migrations/*.sql).
--
-- Unschedules the prune-webhook-alerts-sent-daily pg_cron job. Leaves
-- public.webhook_alerts_sent and public.prune_webhook_alerts_sent(integer)
-- untouched. Idempotent if the job is already absent.

BEGIN;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM cron.job
    WHERE jobname = 'prune-webhook-alerts-sent-daily'
  ) THEN
    PERFORM cron.unschedule('prune-webhook-alerts-sent-daily');
  END IF;
EXCEPTION WHEN OTHERS THEN
  NULL;
END $$;

COMMIT;
