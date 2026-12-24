-- S1 follow-up: durable one-email-per-intent guard for transactional emails.
--
-- Previously, `email_send_log` only enforced uniqueness on `(message_id) WHERE status = 'sent'`,
-- and `enqueueTransactionalEmail` generated a fresh `message_id` on every call while `pgmq.send`
-- had no deduplication. As a result, Stripe webhook replays, concurrent duplicate deliveries, and
-- DLQ replays with a new `message_id` could enqueue/send duplicate license-delivery emails (and
-- Resend's `Idempotency-Key` header only deduplicates for 24 hours, shorter than Stripe's ~72h
-- retry window and unbounded manual/DLQ replays).
--
-- This migration:
--   1. Adds nullable `idempotency_key` to `public.email_send_log`.
--   2. Adds partial unique indexes on `(idempotency_key)` for `status = 'pending'` and
--      `status = 'sent'` (existing NULL rows are unaffected).
--   3. Adds `public.enqueue_email_with_intent(...)` which claims the durable `'pending'` intent
--      and calls `pgmq.send(...)` in a single transaction, so:
--        - Concurrent duplicate deliveries serialize on the unique index and enqueue at most once.
--        - Replays see the existing `'pending'` or `'sent'` row and skip `pgmq.send`.
--        - If `pgmq.send` fails, Postgres rolls back the `'pending'` insert so Stripe can retry.

ALTER TABLE public.email_send_log
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT;

CREATE INDEX IF NOT EXISTS idx_email_send_log_idempotency_key
  ON public.email_send_log (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_email_send_log_idempotency_pending_unique
  ON public.email_send_log (idempotency_key)
  WHERE idempotency_key IS NOT NULL AND status = 'pending';

CREATE UNIQUE INDEX IF NOT EXISTS idx_email_send_log_idempotency_sent_unique
  ON public.email_send_log (idempotency_key)
  WHERE idempotency_key IS NOT NULL AND status = 'sent';

CREATE OR REPLACE FUNCTION public.enqueue_email_with_intent(
  queue_name TEXT,
  payload JSONB,
  p_message_id TEXT,
  p_template_name TEXT,
  p_recipient_email TEXT,
  p_idempotency_key TEXT DEFAULT NULL
)
RETURNS TABLE(enqueued BOOLEAN, queue_msg_id BIGINT, existing_message_id TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pgmq
AS $$
DECLARE
  v_key TEXT := NULLIF(BTRIM(p_idempotency_key), '');
  v_existing_message_id TEXT;
  v_msg_id BIGINT;
BEGIN
  IF v_key IS NOT NULL THEN
    SELECT l.message_id INTO v_existing_message_id
    FROM public.email_send_log l
    WHERE l.idempotency_key = v_key
      AND l.status IN ('pending', 'sent')
    ORDER BY (l.status = 'sent') DESC, l.created_at ASC
    LIMIT 1;

    IF FOUND THEN
      RETURN QUERY SELECT FALSE, NULL::BIGINT, v_existing_message_id;
      RETURN;
    END IF;

    INSERT INTO public.email_send_log (
      message_id,
      template_name,
      recipient_email,
      status,
      idempotency_key
    )
    VALUES (
      p_message_id,
      p_template_name,
      p_recipient_email,
      'pending',
      v_key
    )
    ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL AND status = 'pending'
    DO NOTHING;

    IF NOT FOUND THEN
      SELECT l.message_id INTO v_existing_message_id
      FROM public.email_send_log l
      WHERE l.idempotency_key = v_key
        AND l.status IN ('pending', 'sent')
      ORDER BY (l.status = 'sent') DESC, l.created_at ASC
      LIMIT 1;

      RETURN QUERY SELECT FALSE, NULL::BIGINT, v_existing_message_id;
      RETURN;
    END IF;
  ELSE
    INSERT INTO public.email_send_log (
      message_id,
      template_name,
      recipient_email,
      status
    )
    VALUES (
      p_message_id,
      p_template_name,
      p_recipient_email,
      'pending'
    );
  END IF;

  BEGIN
    v_msg_id := pgmq.send(queue_name, payload);
  EXCEPTION WHEN undefined_table THEN
    PERFORM pgmq.create(queue_name);
    v_msg_id := pgmq.send(queue_name, payload);
  END;

  RETURN QUERY SELECT TRUE, v_msg_id, p_message_id;
END;
$$;

REVOKE ALL ON FUNCTION public.enqueue_email_with_intent(TEXT, JSONB, TEXT, TEXT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_email_with_intent(TEXT, JSONB, TEXT, TEXT, TEXT, TEXT)
  TO service_role;
