-- Manual-only rollback (down) for supabase/migrations/20261227025841_revoke_waitlist_anon_insert.sql.
-- NOT applied automatically by the Supabase CLI (which only discovers supabase/migrations/*.sql).
--
-- Restores the prior RLS policy and table insert privileges from
-- 20260805102629_waitlist_signups_baseline.sql. Existing rows, indexes, and
-- the validation trigger are preserved untouched.

BEGIN;

DROP POLICY IF EXISTS "service role full access waitlist_signups"
  ON public.waitlist_signups;

GRANT INSERT ON TABLE public.waitlist_signups TO anon, authenticated;

DROP POLICY IF EXISTS "Public waitlist insert with bounded payload"
  ON public.waitlist_signups;

CREATE POLICY "Public waitlist insert with bounded payload"
  ON public.waitlist_signups
  FOR INSERT
  TO anon, authenticated
  WITH CHECK (
    length(email) BETWEEN 5 AND 254
    AND (note IS NULL OR length(note) <= 500)
    AND (source IS NULL OR length(source) <= 64)
    AND (user_agent IS NULL OR length(user_agent) <= 512)
  );

COMMIT;
