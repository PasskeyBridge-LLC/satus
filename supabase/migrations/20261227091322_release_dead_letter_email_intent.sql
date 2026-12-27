BEGIN;

-- The worker logs the reason before calling this RPC. Only a successful
-- move can release the intent. A failed DLQ write rolls back the delete.
CREATE OR REPLACE FUNCTION public.move_to_dlq(
  source_queue TEXT, dlq_name TEXT, message_id BIGINT, payload JSONB
)
RETURNS BIGINT
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pgmq
AS $$
DECLARE
  new_id BIGINT;
BEGIN
  -- Only the worker that removes the source message can move it.
  IF NOT pgmq.delete(source_queue, message_id) THEN
    RETURN NULL;
  END IF;

  BEGIN
    new_id := pgmq.send(dlq_name, payload);
  EXCEPTION WHEN undefined_table THEN
    PERFORM pgmq.create(dlq_name);
    new_id := pgmq.send(dlq_name, payload);
  END;

  IF source_queue = 'transactional_emails' THEN
    UPDATE public.email_send_log AS intent
    SET status = 'dlq'
    WHERE intent.message_id = payload->>'message_id'
      AND intent.status = 'pending';
  END IF;

  RETURN new_id;
END;
$$;

-- An old DLQ log alone is insufficient because the move could have failed.
-- Require the actual dead letter and exclude messages still in the queue.
UPDATE public.email_send_log AS intent
SET status = 'dlq'
WHERE intent.status = 'pending'
  AND EXISTS (
    SELECT 1 FROM pgmq.q_transactional_emails_dlq AS dead
    WHERE dead.message->>'message_id' = intent.message_id
  )
  AND NOT EXISTS (
    SELECT 1 FROM pgmq.q_transactional_emails AS active
    WHERE active.message->>'message_id' = intent.message_id
  );

COMMIT;
