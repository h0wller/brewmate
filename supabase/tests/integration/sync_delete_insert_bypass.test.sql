-- Regression proof for the DELETE/INSERT bypass.
--
-- The CAS trigger guards UPDATE and now owns INSERT, but a whole-row rewrite is
-- still possible if a client can DELETE (or TRUNCATE) the row and then INSERT
-- its own snapshot. The least-privilege migration is what actually closes that
-- path. This script proves both states on a disposable database and rolls back.

BEGIN;

INSERT INTO public.sync(id, data) VALUES ('QA-BYPASS', '{"value":1}');

-- Current migrated state: browser roles cannot destroy the row.
DO $$
BEGIN
  IF has_table_privilege('anon', 'public.sync', 'DELETE')
     OR has_table_privilege('anon', 'public.sync', 'TRUNCATE')
     OR has_table_privilege('anon', 'public.sync', 'REFERENCES')
     OR has_table_privilege('anon', 'public.sync', 'TRIGGER') THEN
    RAISE EXCEPTION 'TEST_FAILED: anon still holds a destructive/administrative privilege';
  END IF;

  IF has_table_privilege('authenticated', 'public.sync', 'DELETE')
     OR has_table_privilege('authenticated', 'public.sync', 'TRUNCATE') THEN
    RAISE EXCEPTION 'TEST_FAILED: authenticated still holds a destructive privilege';
  END IF;

  IF NOT has_table_privilege('anon', 'public.sync', 'SELECT')
     OR NOT has_table_privilege('anon', 'public.sync', 'INSERT')
     OR NOT has_table_privilege('anon', 'public.sync', 'UPDATE') THEN
    RAISE EXCEPTION 'TEST_FAILED: anon lost a required sync privilege';
  END IF;

  -- A leaked service_role key must not be able to rewrite a row via DELETE +
  -- INSERT over the Data API; destructive maintenance stays with the owner.
  IF has_table_privilege('service_role', 'public.sync', 'DELETE')
     OR has_table_privilege('service_role', 'public.sync', 'TRUNCATE') THEN
    RAISE EXCEPTION 'TEST_FAILED: service_role still holds a destructive privilege';
  END IF;
  IF NOT has_table_privilege('service_role', 'public.sync', 'SELECT')
     OR NOT has_table_privilege('service_role', 'public.sync', 'INSERT')
     OR NOT has_table_privilege('service_role', 'public.sync', 'UPDATE') THEN
    RAISE EXCEPTION 'TEST_FAILED: service_role lost a required sync privilege';
  END IF;

  -- No SECURITY DEFINER write path in public can bypass the table ACL/RLS.
  IF EXISTS (
    SELECT 1 FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.prosecdef
  ) THEN
    RAISE EXCEPTION 'TEST_FAILED: public schema contains a SECURITY DEFINER function';
  END IF;
END;
$$;

-- service_role over the Data API cannot delete the row either: DELETE is revoked,
-- so the DELETE + INSERT rewrite is closed for every role.
SET LOCAL ROLE service_role;
SELECT set_config('request.method', 'DELETE', true);
SELECT set_config('request.headers', '{"x-sync-code":"QA-BYPASS"}', true);
DO $$
BEGIN
  BEGIN
    DELETE FROM public.sync WHERE id = 'QA-BYPASS';
    RAISE EXCEPTION 'TEST_FAILED: service_role DELETE unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$$;
RESET ROLE;

-- The finite-version constraint is applied through an idempotency guard; running
-- the guard again must not raise or duplicate it.
DO $reapply$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.sync'::regclass AND conname = 'sync_updated_at_finite'
  ) THEN
    ALTER TABLE public.sync
      ADD CONSTRAINT sync_updated_at_finite
      CHECK (updated_at > '-infinity'::timestamptz AND updated_at < 'infinity'::timestamptz);
  END IF;
END;
$reapply$;

DO $$
BEGIN
  IF (SELECT count(*) FROM pg_constraint
      WHERE conrelid = 'public.sync'::regclass AND conname = 'sync_updated_at_finite') <> 1 THEN
    RAISE EXCEPTION 'TEST_FAILED: sync_updated_at_finite is missing or duplicated';
  END IF;
END;
$$;

SAVEPOINT legacy_configuration;

-- Reproduce the pre-#81 configuration exactly: one permissive ALL policy and
-- full table privileges for the browser roles.
DROP POLICY IF EXISTS sync_select_by_code ON public.sync;
DROP POLICY IF EXISTS sync_insert_by_code ON public.sync;
DROP POLICY IF EXISTS sync_update_by_code ON public.sync;
CREATE POLICY sync_by_code ON public.sync
  FOR ALL TO anon
  USING (id = COALESCE(current_setting('request.headers', true)::jsonb ->> 'x-sync-code', ''))
  WITH CHECK (id = COALESCE(current_setting('request.headers', true)::jsonb ->> 'x-sync-code', ''));
GRANT ALL PRIVILEGES ON TABLE public.sync TO anon, authenticated;

SET LOCAL ROLE anon;
SELECT set_config('request.method', 'POST', true);
SELECT set_config('request.headers', '{"x-sync-code":"QA-BYPASS"}', true);

-- Prove the bypass: DELETE + INSERT overwrites the row with client data.
DELETE FROM public.sync WHERE id = 'QA-BYPASS';
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.sync WHERE id = 'QA-BYPASS') THEN
    RAISE EXCEPTION 'TEST_FAILED: legacy DELETE did not remove the row';
  END IF;
END;
$$;

INSERT INTO public.sync(id, data) VALUES ('QA-BYPASS', '{"value":666}');
DO $$
BEGIN
  IF (SELECT data ->> 'value' FROM public.sync WHERE id = 'QA-BYPASS') <> '666' THEN
    RAISE EXCEPTION 'TEST_FAILED: legacy DELETE + INSERT did not overwrite the row';
  END IF;
END;
$$;

-- TRUNCATE is not subject to RLS, so the legacy grant is destructive on its own.
TRUNCATE public.sync;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.sync) THEN
    RAISE EXCEPTION 'TEST_FAILED: legacy TRUNCATE did not empty the table';
  END IF;
END;
$$;

RESET ROLE;
ROLLBACK TO SAVEPOINT legacy_configuration;

-- The migrated state is restored: destructive privileges stay revoked.
DO $$
BEGIN
  IF has_table_privilege('anon', 'public.sync', 'DELETE')
     OR has_table_privilege('anon', 'public.sync', 'TRUNCATE') THEN
    RAISE EXCEPTION 'TEST_FAILED: rollback to the legacy configuration was not reverted';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'sync'
      AND policyname = 'sync_select_by_code'
  ) THEN
    RAISE EXCEPTION 'TEST_FAILED: least-privilege policies were not restored';
  END IF;
END;
$$;

ROLLBACK;

SELECT 'DELETE/INSERT bypass regression passed; least-privilege state restored' AS result;
