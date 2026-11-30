-- Limit Data API roles to the operations used by BrewMate sync.
-- PostgreSQL RLS does not apply to whole-table TRUNCATE operations, so
-- destructive and administrative table privileges must not be granted to
-- browser-facing roles.
--
-- Rollout dependency: apply after the CAS migration and after all supported
-- clients use SELECT / INSERT / conditional PATCH only.

BEGIN;

REVOKE ALL PRIVILEGES ON TABLE public.sync FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.sync TO anon, authenticated;

-- Keep the row-code isolation but expose only the commands required by sync.
DROP POLICY IF EXISTS sync_by_code ON public.sync;

CREATE POLICY sync_select_by_code ON public.sync
  FOR SELECT TO anon
  USING (
    id = COALESCE(current_setting('request.headers', true)::jsonb ->> 'x-sync-code', '')
  );

CREATE POLICY sync_insert_by_code ON public.sync
  FOR INSERT TO anon
  WITH CHECK (
    id = COALESCE(current_setting('request.headers', true)::jsonb ->> 'x-sync-code', '')
  );

CREATE POLICY sync_update_by_code ON public.sync
  FOR UPDATE TO anon
  USING (
    id = COALESCE(current_setting('request.headers', true)::jsonb ->> 'x-sync-code', '')
  )
  WITH CHECK (
    id = COALESCE(current_setting('request.headers', true)::jsonb ->> 'x-sync-code', '')
  );

COMMIT;
