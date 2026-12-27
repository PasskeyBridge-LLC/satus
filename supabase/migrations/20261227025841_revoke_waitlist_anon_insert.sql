-- F-13: Remove direct anon and authenticated insert access to public.waitlist_signups.
--
-- Public signups enter exclusively through POST /api/public/waitlist, which
-- validates the payload and enforces per-IP rate limiting before writing via
-- supabaseAdmin (service_role). Retaining an anon/authenticated INSERT policy
-- allowed anyone with the public publishable key to POST directly to PostgREST
-- /rest/v1/waitlist_signups, bypassing rate limits and pre-occupying
-- (email, tier) unique keys so legitimate signups later hit 23505 and receive
-- no confirmation email.
--
-- This migration:
--   1. Drops direct anon/authenticated INSERT policies on public.waitlist_signups.
--   2. Keeps RLS enabled and adds an explicit service_role-only policy using
--      the scalar-subquery initPlan form ((SELECT auth.role()) = 'service_role')
--      consistent with the other service-only tables in public.
--   3. Revokes table privileges from PUBLIC, anon, and authenticated while
--      preserving service_role privileges for /api/public/waitlist.

DROP POLICY IF EXISTS "Public waitlist insert with bounded payload"
  ON public.waitlist_signups;

DROP POLICY IF EXISTS "Anyone can submit a waitlist signup"
  ON public.waitlist_signups;

ALTER TABLE public.waitlist_signups ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.waitlist_signups FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.waitlist_signups TO service_role;

DROP POLICY IF EXISTS "service role full access waitlist_signups"
  ON public.waitlist_signups;

CREATE POLICY "service role full access waitlist_signups"
  ON public.waitlist_signups
  FOR ALL
  TO service_role
  USING ((SELECT auth.role()) = 'service_role')
  WITH CHECK ((SELECT auth.role()) = 'service_role');
