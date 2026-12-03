-- Restrict Supabase Data API roles to the operations used by BrewMate sync.
-- PostgreSQL RLS does not apply to whole-table TRUNCATE operations, so
-- destructive and administrative table privileges must not be granted to
-- browser-facing roles.
--
-- Rollout dependency:
-- 1. Deploy clients using SELECT / INSERT / conditional PATCH only.
-- 2. Apply the CAS migration (20261130165000).
-- 3. Apply this least-privilege migration.
--
-- The PostgreSQL catalog audit found legacy defaults for objects created by
-- the application migration owner (postgres) in public. Revoke those too:
-- otherwise future tables/sequences/functions silently regain client grants.
-- service_role defaults are intentionally preserved.
--
-- Platform-owned defaults for objects created as supabase_admin are not
-- modified: the application migration role is not a member of supabase_admin.
-- Do not try to change platform role defaults from an application migration.

BEGIN;

REVOKE ALL PRIVILEGES ON TABLE public.sync FROM PUBLIC, anon, authenticated;
-- The current browser client uses the public anon key. Authenticated-user
-- sync is not a supported flow and receives no table privileges or RLS policy.
GRANT SELECT, INSERT, UPDATE ON TABLE public.sync TO anon;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON TABLES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON SEQUENCES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE EXECUTE ON FUNCTIONS FROM anon, authenticated;

-- PostgreSQL grants EXECUTE to PUBLIC by default for new functions.
-- Per-schema REVOKE cannot cancel a global default grant, so remove it from
-- future functions created by the application migration owner in all schemas.
ALTER DEFAULT PRIVILEGES FOR ROLE postgres
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- Keep row-code isolation but expose only commands required by browser sync.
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

-- Rollback (only after the matching client rollout has been deliberately reverted):
-- BEGIN;
-- DROP POLICY IF EXISTS sync_select_by_code ON public.sync;
-- DROP POLICY IF EXISTS sync_insert_by_code ON public.sync;
-- DROP POLICY IF EXISTS sync_update_by_code ON public.sync;
-- CREATE POLICY sync_by_code ON public.sync
--   FOR ALL TO anon
--   USING (id = COALESCE(current_setting('request.headers', true)::jsonb ->> 'x-sync-code', ''))
--   WITH CHECK (id = COALESCE(current_setting('request.headers', true)::jsonb ->> 'x-sync-code', ''));
-- GRANT ALL PRIVILEGES ON TABLE public.sync TO anon, authenticated;
-- ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
--   GRANT ALL ON TABLES TO anon, authenticated;
-- ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
--   GRANT ALL ON SEQUENCES TO anon, authenticated;
-- ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
--   GRANT EXECUTE ON FUNCTIONS TO anon, authenticated;
-- ALTER DEFAULT PRIVILEGES FOR ROLE postgres
--   GRANT EXECUTE ON FUNCTIONS TO PUBLIC;
-- COMMIT;
--
-- The CAS migration rollback is separate and must only be applied after clients
-- have been reverted: DROP TRIGGER sync_enforce_cas_write ON public.sync;
-- DROP FUNCTION public.enforce_sync_cas_write();
