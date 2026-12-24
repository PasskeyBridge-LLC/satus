-- Manual-only rollback (down) for supabase/migrations/20261223100000_email_durable_intent.sql.
-- NOT applied automatically by the Supabase CLI (which only discovers supabase/migrations/*.sql).
--
-- Reverses all schema objects added by 20261223100000_email_durable_intent.sql:
--   1. Drops public.enqueue_email_with_intent(TEXT, JSONB, TEXT, TEXT, TEXT, TEXT) and its ACLs.
--   2. Drops the three partial indexes on public.email_send_log(idempotency_key).
--   3. Drops the nullable public.email_send_log.idempotency_key column.
--
-- Existing rows in public.email_send_log and all pre-existing columns, constraints, indexes,
-- RLS policies, grants, and functions (including public.enqueue_email) are preserved; only the
-- values stored in idempotency_key are removed when the column is dropped.
--
-- Roll back application code calling public.enqueue_email_with_intent before executing this script.

BEGIN;

DROP FUNCTION IF EXISTS public.enqueue_email_with_intent(
  TEXT,
  JSONB,
  TEXT,
  TEXT,
  TEXT,
  TEXT
);

DROP INDEX IF EXISTS public.idx_email_send_log_idempotency_sent_unique;
DROP INDEX IF EXISTS public.idx_email_send_log_idempotency_pending_unique;
DROP INDEX IF EXISTS public.idx_email_send_log_idempotency_key;

ALTER TABLE public.email_send_log
  DROP COLUMN IF EXISTS idempotency_key;

COMMIT;
