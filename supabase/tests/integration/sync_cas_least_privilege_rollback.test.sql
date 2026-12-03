-- Exercise the rollback plan for the baseline + CAS + least-privilege stack.
-- This script runs only against the disposable PostgreSQL container in CI.
-- Every reversal is rolled back at the end so following tests see the migrated state.

BEGIN;

DROP POLICY IF EXISTS sync_select_by_code ON public.sync;
DROP POLICY IF EXISTS sync_insert_by_code ON public.sync;
DROP POLICY IF EXISTS sync_update_by_code ON public.sync;

CREATE POLICY sync_by_code ON public.sync
  FOR ALL TO anon
  USING (
    id = COALESCE(current_setting('request.headers', true)::jsonb ->> 'x-sync-code', '')
  )
  WITH CHECK (
    id = COALESCE(current_setting('request.headers', true)::jsonb ->> 'x-sync-code', '')
  );

GRANT ALL PRIVILEGES ON TABLE public.sync TO anon, authenticated;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT ALL ON TABLES TO anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT ALL ON SEQUENCES TO anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT EXECUTE ON FUNCTIONS TO anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres
  GRANT EXECUTE ON FUNCTIONS TO PUBLIC;

DROP TRIGGER IF EXISTS sync_enforce_cas_write ON public.sync;
-- The PostgREST fixture has a second trigger using the same function.
DROP TRIGGER IF EXISTS sync_auth_probe_guard ON public.sync_auth_probe;
DROP FUNCTION IF EXISTS public.enforce_sync_cas_write();

DO $rollback_assertions$
BEGIN
  IF NOT has_table_privilege('anon', 'public.sync', 'DELETE')
     OR NOT has_table_privilege('anon', 'public.sync', 'TRUNCATE')
     OR NOT has_table_privilege('authenticated', 'public.sync', 'DELETE')
     OR NOT has_table_privilege('authenticated', 'public.sync', 'TRUNCATE') THEN
    RAISE EXCEPTION 'rollback did not restore original destructive table grants';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'sync'
      AND policyname = 'sync_by_code'
      AND cmd = 'ALL'
      AND roles @> ARRAY['anon']::name[]
  ) OR EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'sync'
      AND policyname IN ('sync_select_by_code', 'sync_insert_by_code', 'sync_update_by_code')
  ) THEN
    RAISE EXCEPTION 'rollback did not restore the original anon ALL policy';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'public.sync'::regclass
      AND tgname = 'sync_enforce_cas_write'
      AND NOT tgisinternal
  ) OR to_regprocedure('public.enforce_sync_cas_write()') IS NOT NULL THEN
    RAISE EXCEPTION 'rollback did not remove the CAS trigger/function';
  END IF;
END;
$rollback_assertions$;

-- Verify the restored defaults on objects actually created during the rollback.
CREATE TABLE public.brewmate_rollback_table_probe (id bigint);
DO $table_probe$
BEGIN
  IF NOT has_table_privilege('anon', 'public.brewmate_rollback_table_probe', 'DELETE')
     OR NOT has_table_privilege('authenticated', 'public.brewmate_rollback_table_probe', 'DELETE') THEN
    RAISE EXCEPTION 'rollback did not restore future table grants';
  END IF;
END;
$table_probe$;
DROP TABLE public.brewmate_rollback_table_probe;

CREATE SEQUENCE public.brewmate_rollback_sequence_probe;
DO $sequence_probe$
BEGIN
  IF NOT has_sequence_privilege('anon', 'public.brewmate_rollback_sequence_probe', 'USAGE')
     OR NOT has_sequence_privilege('authenticated', 'public.brewmate_rollback_sequence_probe', 'USAGE') THEN
    RAISE EXCEPTION 'rollback did not restore future sequence grants';
  END IF;
END;
$sequence_probe$;
DROP SEQUENCE public.brewmate_rollback_sequence_probe;

CREATE FUNCTION public.brewmate_rollback_function_probe()
RETURNS integer
LANGUAGE sql
IMMUTABLE
AS 'SELECT 1';
DO $function_probe$
BEGIN
  IF NOT has_function_privilege('anon', 'public.brewmate_rollback_function_probe()', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.brewmate_rollback_function_probe()', 'EXECUTE') THEN
    RAISE EXCEPTION 'rollback did not restore future function EXECUTE grants';
  END IF;
END;
$function_probe$;
DROP FUNCTION public.brewmate_rollback_function_probe();

-- Restore the pre-test state atomically.
ROLLBACK;

-- Verify rollback testing itself left the least-privilege deployment intact.
DO $post_rollback$
BEGIN
  IF has_table_privilege('anon', 'public.sync', 'DELETE')
     OR has_table_privilege('authenticated', 'public.sync', 'DELETE') THEN
    RAISE EXCEPTION 'rollback test leaked destructive grants into the live test state';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'public.sync'::regclass
      AND tgname = 'sync_enforce_cas_write'
      AND NOT tgisinternal
  ) OR to_regprocedure('public.enforce_sync_cas_write()') IS NULL THEN
    RAISE EXCEPTION 'rollback test did not restore the CAS trigger/function after ROLLBACK';
  END IF;

  IF (SELECT count(*) FROM pg_policies
      WHERE schemaname = 'public'
        AND tablename = 'sync'
        AND policyname IN ('sync_select_by_code', 'sync_insert_by_code', 'sync_update_by_code')) <> 3 THEN
    RAISE EXCEPTION 'rollback test did not restore the split least-privilege policies';
  END IF;
END;
$post_rollback$;
