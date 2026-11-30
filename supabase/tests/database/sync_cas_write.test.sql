-- Run after the sync CAS barrier migration in an isolated Supabase test database.
-- The whole script rolls back. It uses synthetic temporary tables and no user data.

BEGIN;

CREATE TEMP TABLE sync_cas_probe (
  id text PRIMARY KEY,
  data jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE sync_cas_probe ENABLE ROW LEVEL SECURITY;
CREATE POLICY sync_cas_probe_by_code ON sync_cas_probe
  FOR ALL TO anon
  USING (id = COALESCE(current_setting('request.headers', true)::jsonb ->> 'x-sync-code', ''))
  WITH CHECK (id = COALESCE(current_setting('request.headers', true)::jsonb ->> 'x-sync-code', ''));
CREATE POLICY sync_cas_probe_by_code_auth ON sync_cas_probe
  FOR ALL TO authenticated
  USING (id = COALESCE(current_setting('request.headers', true)::jsonb ->> 'x-sync-code', ''))
  WITH CHECK (id = COALESCE(current_setting('request.headers', true)::jsonb ->> 'x-sync-code', ''));

GRANT SELECT, INSERT, UPDATE ON sync_cas_probe TO anon, authenticated;
CREATE TRIGGER sync_cas_probe_guard
  BEFORE UPDATE ON sync_cas_probe
  FOR EACH ROW EXECUTE FUNCTION public.enforce_sync_cas_write();

CREATE TEMP TABLE sync_cas_probe_nullable (
  id text PRIMARY KEY,
  data jsonb NOT NULL,
  updated_at timestamptz
);

ALTER TABLE sync_cas_probe_nullable ENABLE ROW LEVEL SECURITY;
CREATE POLICY sync_cas_probe_nullable_by_code ON sync_cas_probe_nullable
  FOR ALL TO anon
  USING (id = COALESCE(current_setting('request.headers', true)::jsonb ->> 'x-sync-code', ''))
  WITH CHECK (id = COALESCE(current_setting('request.headers', true)::jsonb ->> 'x-sync-code', ''));

GRANT SELECT, INSERT, UPDATE ON sync_cas_probe_nullable TO anon;
CREATE TRIGGER sync_cas_probe_nullable_guard
  BEFORE UPDATE ON sync_cas_probe_nullable
  FOR EACH ROW EXECUTE FUNCTION public.enforce_sync_cas_write();

SET LOCAL ROLE anon;
SELECT set_config('request.method', 'POST', true);
SELECT set_config('request.headers', '{"x-sync-code":"QA-SYNTHETIC"}', true);

-- First-time POST/INSERT remains available.
INSERT INTO sync_cas_probe(id, data) VALUES ('QA-SYNTHETIC', '{"value":1}');

-- The old POST/upsert conflict-update path is rejected and leaves the row intact.
DO $$
BEGIN
  BEGIN
    INSERT INTO sync_cas_probe(id, data) VALUES ('QA-SYNTHETIC', '{"value":99}')
    ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = clock_timestamp();
    RAISE EXCEPTION 'TEST_FAILED: legacy POST upsert unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE 'SYNC_CLIENT_UPGRADE_REQUIRED:%' THEN RAISE; END IF;
  END;

  IF (SELECT data ->> 'value' FROM sync_cas_probe WHERE id='QA-SYNTHETIC') <> '1' THEN
    RAISE EXCEPTION 'TEST_FAILED: legacy POST upsert changed the row';
  END IF;
END;
$$;

-- A valid PATCH token succeeds and updated_at advances.
DO $$
DECLARE
  token text;
BEGIN
  SELECT updated_at::text INTO token FROM sync_cas_probe WHERE id='QA-SYNTHETIC';
  PERFORM set_config('request.method', 'PATCH', true);
  PERFORM set_config('request.headers', jsonb_build_object(
    'x-sync-code', 'QA-SYNTHETIC',
    'x-sync-expected-updated-at', token
  )::text, true);

  UPDATE sync_cas_probe
  SET data='{"value":2}', updated_at=clock_timestamp()
  WHERE id='QA-SYNTHETIC' AND updated_at=token::timestamptz;

  IF NOT FOUND THEN RAISE EXCEPTION 'TEST_FAILED: valid CAS PATCH did not update'; END IF;
END;
$$;

-- Missing token is rejected even if a caller omits the version predicate.
DO $$
BEGIN
  PERFORM set_config('request.headers', '{"x-sync-code":"QA-SYNTHETIC"}', true);
  BEGIN
    UPDATE sync_cas_probe SET data='{"value":3}', updated_at=clock_timestamp()
    WHERE id='QA-SYNTHETIC';
    RAISE EXCEPTION 'TEST_FAILED: PATCH without token unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE 'SYNC_CAS_TOKEN_REQUIRED:%' THEN RAISE; END IF;
  END;
END;
$$;

-- Malformed token is rejected.
DO $$
BEGIN
  PERFORM set_config('request.headers', jsonb_build_object(
    'x-sync-code', 'QA-SYNTHETIC',
    'x-sync-expected-updated-at', 'not-a-timestamp'
  )::text, true);
  BEGIN
    UPDATE sync_cas_probe SET data='{"value":4}', updated_at=clock_timestamp()
    WHERE id='QA-SYNTHETIC';
    RAISE EXCEPTION 'TEST_FAILED: malformed token unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE 'SYNC_CAS_TOKEN_INVALID:%' THEN RAISE; END IF;
  END;
END;
$$;

-- Stale token is rejected even when the caller omits the version predicate.
DO $$
DECLARE
  stale_token text;
BEGIN
  SELECT (updated_at - interval '1 second')::text INTO stale_token
  FROM sync_cas_probe WHERE id='QA-SYNTHETIC';
  PERFORM set_config('request.headers', jsonb_build_object(
    'x-sync-code', 'QA-SYNTHETIC',
    'x-sync-expected-updated-at', stale_token
  )::text, true);

  BEGIN
    UPDATE sync_cas_probe SET data='{"value":5}', updated_at=clock_timestamp()
    WHERE id='QA-SYNTHETIC';
    RAISE EXCEPTION 'TEST_FAILED: stale token unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE 'SYNC_CAS_CONFLICT:%' THEN RAISE; END IF;
  END;
END;
$$;

-- A correct token cannot be reused without advancing updated_at.
DO $$
DECLARE
  token text;
BEGIN
  SELECT updated_at::text INTO token FROM sync_cas_probe WHERE id='QA-SYNTHETIC';
  PERFORM set_config('request.headers', jsonb_build_object(
    'x-sync-code', 'QA-SYNTHETIC',
    'x-sync-expected-updated-at', token
  )::text, true);

  BEGIN
    UPDATE sync_cas_probe SET data='{"value":6}', updated_at=token::timestamptz
    WHERE id='QA-SYNTHETIC';
    RAISE EXCEPTION 'TEST_FAILED: non-advancing updated_at unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE 'SYNC_CAS_VERSION_NOT_ADVANCED:%' THEN RAISE; END IF;
  END;
END;
$$;

-- Other HTTP methods are not accepted for an update.
DO $$
DECLARE
  token text;
BEGIN
  SELECT updated_at::text INTO token FROM sync_cas_probe WHERE id='QA-SYNTHETIC';
  PERFORM set_config('request.method', 'PUT', true);
  PERFORM set_config('request.headers', jsonb_build_object(
    'x-sync-code', 'QA-SYNTHETIC',
    'x-sync-expected-updated-at', token
  )::text, true);

  BEGIN
    UPDATE sync_cas_probe SET data='{"value":7}', updated_at=clock_timestamp()
    WHERE id='QA-SYNTHETIC';
    RAISE EXCEPTION 'TEST_FAILED: PUT update unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE 'SYNC_CAS_METHOD_REQUIRED:%' THEN RAISE; END IF;
  END;
END;
$$;

-- The __NULL__ sentinel remains supported for a nullable legacy schema.
DO $$
BEGIN
  PERFORM set_config('request.method', 'POST', true);
  INSERT INTO sync_cas_probe_nullable(id, data, updated_at)
  VALUES ('QA-SYNTHETIC', '{"value":1}', NULL);

  PERFORM set_config('request.method', 'PATCH', true);
  PERFORM set_config('request.headers', '{"x-sync-code":"QA-SYNTHETIC","x-sync-expected-updated-at":"__NULL__"}', true);
  UPDATE sync_cas_probe_nullable
  SET data='{"value":2}', updated_at=clock_timestamp()
  WHERE id='QA-SYNTHETIC' AND updated_at IS NULL;

  IF NOT FOUND THEN RAISE EXCEPTION 'TEST_FAILED: null-token CAS PATCH did not update'; END IF;
END;
$$;

-- Existing x-sync-code RLS isolation remains effective.
DO $$
DECLARE
  affected integer;
BEGIN
  PERFORM set_config('request.headers', '{"x-sync-code":"WRONG-CODE","x-sync-expected-updated-at":"__NULL__"}', true);
  UPDATE sync_cas_probe SET data='{"value":8}', updated_at=clock_timestamp()
  WHERE id='QA-SYNTHETIC';
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 0 THEN RAISE EXCEPTION 'TEST_FAILED: wrong sync code updated a row'; END IF;
END;
$$;

-- The authenticated Data API role is guarded too if it gains a row policy later.
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT set_config('request.method', 'POST', true);
SELECT set_config('request.headers', '{"x-sync-code":"QA-SYNTHETIC"}', true);
DO $$
BEGIN
  BEGIN
    INSERT INTO sync_cas_probe(id, data) VALUES ('QA-SYNTHETIC', '{"value":90}')
    ON CONFLICT (id) DO UPDATE SET data=EXCLUDED.data, updated_at=clock_timestamp();
    RAISE EXCEPTION 'TEST_FAILED: authenticated legacy upsert unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE 'SYNC_CLIENT_UPGRADE_REQUIRED:%' THEN RAISE; END IF;
  END;
END;
$$;

-- Trusted database maintenance is not blocked by the Data API barrier.
RESET ROLE;
UPDATE sync_cas_probe SET data='{"value":10}', updated_at=clock_timestamp()
WHERE id='QA-SYNTHETIC';
DO $$
BEGIN
  IF (SELECT data ->> 'value' FROM sync_cas_probe WHERE id='QA-SYNTHETIC') <> '10' THEN
    RAISE EXCEPTION 'TEST_FAILED: trusted maintenance update did not succeed';
  END IF;
END;
$$;

ROLLBACK;

SELECT 'sync CAS barrier SQL assertions passed; transaction rolled back' AS result;
