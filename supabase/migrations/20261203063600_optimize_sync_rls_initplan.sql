-- Cache the request-header lookup once per statement in the three sync row-code
-- policies. This is equivalent to the original predicate but allows PostgreSQL
-- to plan the uncorrelated scalar subquery as an InitPlan instead of evaluating
-- current_setting() for each candidate row.
--
-- This changes only policy expression evaluation cost. Role scope, commands,
-- grants, row-code matching, and fail-closed malformed-JSON behavior are kept.

BEGIN;

DROP POLICY IF EXISTS sync_select_by_code ON public.sync;
DROP POLICY IF EXISTS sync_insert_by_code ON public.sync;
DROP POLICY IF EXISTS sync_update_by_code ON public.sync;

CREATE POLICY sync_select_by_code ON public.sync
  FOR SELECT TO anon
  USING (
    id = COALESCE(
      (SELECT current_setting('request.headers', true)::jsonb ->> 'x-sync-code'),
      ''
    )
  );

CREATE POLICY sync_insert_by_code ON public.sync
  FOR INSERT TO anon
  WITH CHECK (
    id = COALESCE(
      (SELECT current_setting('request.headers', true)::jsonb ->> 'x-sync-code'),
      ''
    )
  );

CREATE POLICY sync_update_by_code ON public.sync
  FOR UPDATE TO anon
  USING (
    id = COALESCE(
      (SELECT current_setting('request.headers', true)::jsonb ->> 'x-sync-code'),
      ''
    )
  )
  WITH CHECK (
    id = COALESCE(
      (SELECT current_setting('request.headers', true)::jsonb ->> 'x-sync-code'),
      ''
    )
  );

COMMIT;
