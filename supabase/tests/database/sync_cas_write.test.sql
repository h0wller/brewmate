-- Run after the sync CAS hardening migration in an isolated Supabase test database.
-- The whole script rolls back. It uses synthetic temporary tables and no user data.

BEGIN;

-- Created inside the transaction so ROLLBACK drops it; guarded so a rerun on a
-- dirty test database does not fail with "role already exists".
DO $role$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sync_untrusted_probe') THEN
    EXECUTE 'CREATE ROLE sync_untrusted_probe NOLOGIN';
  END IF;
END;
$role$;

CREATE TEMP TABLE sync_cas_probe (
  id text PRIMARY KEY,
  data jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE sync_cas_probe
  ADD CONSTRAINT sync_cas_probe_finite
  CHECK (updated_at > '-infinity'::timestamptz AND updated_at < 'infinity'::timestamptz);

ALTER TABLE sync_cas_probe ENABLE ROW LEVEL SECURITY;
CREATE OR REPLACE FUNCTION pg_temp.sync_cas_probe_code() RETURNS text
LANGUAGE plpgsql STABLE AS $fn$
DECLARE h text := current_setting('request.headers', true);
BEGIN
  IF COALESCE(h, '') = '' THEN RETURN ''; END IF;
  BEGIN
    RETURN COALESCE(h::jsonb ->> 'x-sync-code', '');
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN '';
  END;
END;
$fn$;

-- The ACL migration revokes the default PUBLIC EXECUTE on functions, so the
-- policy helper needs an explicit grant for the roles the test switches to.
GRANT EXECUTE ON FUNCTION pg_temp.sync_cas_probe_code()
  TO anon, authenticated, sync_untrusted_probe, service_role;

CREATE POLICY sync_cas_probe_by_code ON sync_cas_probe
  FOR ALL TO anon
  USING (id = pg_temp.sync_cas_probe_code())
  WITH CHECK (id = pg_temp.sync_cas_probe_code());
CREATE POLICY sync_cas_probe_by_code_auth ON sync_cas_probe
  FOR ALL TO authenticated
  USING (id = pg_temp.sync_cas_probe_code())
  WITH CHECK (id = pg_temp.sync_cas_probe_code());
CREATE POLICY sync_cas_probe_untrusted ON sync_cas_probe
  FOR ALL TO sync_untrusted_probe
  USING (id = pg_temp.sync_cas_probe_code())
  WITH CHECK (id = pg_temp.sync_cas_probe_code());
GRANT SELECT, INSERT, UPDATE ON sync_cas_probe
  TO anon, authenticated, sync_untrusted_probe, service_role;
CREATE TRIGGER sync_cas_probe_guard
  BEFORE INSERT OR UPDATE ON sync_cas_probe
  FOR EACH ROW EXECUTE FUNCTION public.enforce_sync_cas_write();

CREATE TEMP TABLE sync_cas_probe_nullable (
  id text PRIMARY KEY,
  data jsonb NOT NULL,
  updated_at timestamptz
);
ALTER TABLE sync_cas_probe_nullable ENABLE ROW LEVEL SECURITY;
CREATE POLICY sync_cas_probe_nullable_by_code ON sync_cas_probe_nullable
  FOR ALL TO anon
  USING (id = pg_temp.sync_cas_probe_code())
  WITH CHECK (id = pg_temp.sync_cas_probe_code());
GRANT SELECT, INSERT, UPDATE ON sync_cas_probe_nullable TO anon;
CREATE TRIGGER sync_cas_probe_nullable_guard
  BEFORE INSERT OR UPDATE ON sync_cas_probe_nullable
  FOR EACH ROW EXECUTE FUNCTION public.enforce_sync_cas_write();

CREATE TEMP TABLE sync_cas_header_probe (
  id text PRIMARY KEY,
  data jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER sync_cas_header_probe_guard
  BEFORE INSERT OR UPDATE ON sync_cas_header_probe
  FOR EACH ROW EXECUTE FUNCTION public.enforce_sync_cas_write();

GRANT SELECT, INSERT, UPDATE ON sync_cas_header_probe TO anon;

-- Trusted direct SQL context: seed the row and prove the CHECK bound still
-- applies without any PostgREST request GUCs.
INSERT INTO sync_cas_probe(id, data) VALUES ('QA-SYNTHETIC', '{"value":1}');

DO $$
BEGIN
  BEGIN
    UPDATE sync_cas_probe SET updated_at = 'infinity' WHERE id = 'QA-SYNTHETIC';
    RAISE EXCEPTION 'TEST_FAILED: direct infinity update unexpectedly succeeded';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO sync_cas_probe(id, data, updated_at)
    VALUES ('QA-DIRECT-INFINITY', '{"value":0}', '-infinity');
    RAISE EXCEPTION 'TEST_FAILED: direct -infinity insert unexpectedly succeeded';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END;
$$;

-- Historical nullable legacy row, written on the trusted path before the
-- Data API barrier existed.
INSERT INTO sync_cas_probe_nullable(id, data, updated_at)
VALUES ('QA-SYNTHETIC', '{"value":1}', NULL);

INSERT INTO sync_cas_header_probe(id, data) VALUES ('QA-HEADER', '{"value":1}');

SET LOCAL ROLE anon;
SELECT set_config('request.method', 'POST', true);
SELECT set_config('request.headers', '{"x-sync-code":"QA-INFINITY"}', true);

-- A Data API INSERT ignores a client-supplied infinity and stores server time.
INSERT INTO sync_cas_probe(id, data, updated_at)
VALUES ('QA-INFINITY', '{"value":1}', 'infinity');

DO $$
BEGIN
  IF NOT (
    SELECT updated_at > '-infinity'::timestamptz AND updated_at < 'infinity'::timestamptz
      AND abs(extract(epoch FROM (updated_at - clock_timestamp()))) < 300
    FROM sync_cas_probe WHERE id = 'QA-INFINITY'
  ) THEN
    RAISE EXCEPTION 'TEST_FAILED: Data API INSERT did not receive finite server time';
  END IF;
END;
$$;

SELECT set_config('request.method', 'POST', true);
SELECT set_config('request.headers', '{"x-sync-code":"QA-SYNTHETIC"}', true);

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

-- A valid PATCH token succeeds; the client's -infinity candidate is replaced
-- by a finite, strictly advancing server version.
DO $$
DECLARE
  token text;
  previous timestamptz;
  stored timestamptz;
BEGIN
  SELECT updated_at::text, updated_at INTO token, previous
  FROM sync_cas_probe WHERE id='QA-SYNTHETIC';
  PERFORM set_config('request.method', 'PATCH', true);
  PERFORM set_config('request.headers', jsonb_build_object(
    'x-sync-code', 'QA-SYNTHETIC',
    'x-sync-expected-updated-at', token
  )::text, true);

  UPDATE sync_cas_probe
  SET data='{"value":2}', updated_at='-infinity'
  WHERE id='QA-SYNTHETIC' AND updated_at=token::timestamptz;

  IF NOT FOUND THEN RAISE EXCEPTION 'TEST_FAILED: valid CAS PATCH did not update'; END IF;

  SELECT updated_at INTO stored FROM sync_cas_probe WHERE id='QA-SYNTHETIC';
  IF stored <= previous THEN
    RAISE EXCEPTION 'TEST_FAILED: server version did not advance';
  END IF;
  IF NOT (stored > '-infinity'::timestamptz AND stored < 'infinity'::timestamptz) THEN
    RAISE EXCEPTION 'TEST_FAILED: server stored a non-finite version';
  END IF;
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

-- Trigger boundary: the CAS trigger converts malformed request headers into a
-- barrier error. The table has no casting RLS policy, so the trigger handler is
-- exercised without a policy error preempting it.
DO $$
BEGIN
  PERFORM set_config('request.headers', 'not-json', true);
  BEGIN
    UPDATE sync_cas_header_probe SET data='{"value":3}', updated_at=clock_timestamp()
    WHERE id='QA-HEADER';
    RAISE EXCEPTION 'TEST_FAILED: malformed headers write unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE 'SYNC_CAS_HEADERS_INVALID:%' THEN RAISE; END IF;
  END;
END;
$$;

-- Explicit trigger-level fail-closed check: a full Data API context with empty
-- headers must be rejected by the CAS trigger before any row write happens.
DO $$
BEGIN
  PERFORM set_config('request.method', 'PATCH', true);
  PERFORM set_config('request.path', '/rest/v1/sync', true);
  PERFORM set_config('request.headers', '', true);
  BEGIN
    UPDATE sync_cas_header_probe SET data='{"value":7}', updated_at=clock_timestamp()
    WHERE id='QA-HEADER';
    RAISE EXCEPTION 'TEST_FAILED: empty headers at the CAS trigger unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE 'SYNC_CAS_TOKEN_REQUIRED:%' THEN RAISE; END IF;
  END;
END;
$$;

-- RLS boundary: malformed request headers must not bypass row-level protection.
-- The safe policy helper turns invalid JSON into an empty sync code, so the row
-- is filtered and the UPDATE affects zero rows (fail-closed). The CAS trigger's
-- malformed-header error is covered separately by sync_cas_header_probe.
DO $$
DECLARE before_value text; affected integer;
BEGIN
  PERFORM set_config('request.method', 'PATCH', true);
  PERFORM set_config('request.headers', '{"x-sync-code":"QA-SYNTHETIC"}', true);

  SELECT data ->> 'value' INTO before_value FROM sync_cas_probe WHERE id='QA-SYNTHETIC';

  PERFORM set_config('request.headers', 'not-json', true);
  BEGIN
    UPDATE sync_cas_probe SET data='{"value":100}', updated_at=clock_timestamp()
    WHERE id='QA-SYNTHETIC';
    GET DIAGNOSTICS affected = ROW_COUNT;
    IF affected <> 0 THEN
      RAISE EXCEPTION 'TEST_FAILED: malformed headers bypassed the row-level policy';
    END IF;
  EXCEPTION WHEN invalid_text_representation THEN
    NULL;
  END;

  PERFORM set_config('request.headers', '{"x-sync-code":"QA-SYNTHETIC"}', true);

  IF (SELECT data ->> 'value' FROM sync_cas_probe WHERE id='QA-SYNTHETIC') <> before_value THEN
    RAISE EXCEPTION 'TEST_FAILED: malformed headers reached a row write';
  END IF;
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

-- A non-advancing client value is now ignored: the server advances the version
-- itself and the write succeeds.
DO $$
DECLARE
  token text;
  previous timestamptz;
  stored timestamptz;
BEGIN
  SELECT updated_at::text, updated_at INTO token, previous
  FROM sync_cas_probe WHERE id='QA-SYNTHETIC';
  PERFORM set_config('request.headers', jsonb_build_object(
    'x-sync-code', 'QA-SYNTHETIC',
    'x-sync-expected-updated-at', token
  )::text, true);

  UPDATE sync_cas_probe SET data='{"value":6}', updated_at=token::timestamptz
  WHERE id='QA-SYNTHETIC' AND updated_at=token::timestamptz;

  IF NOT FOUND THEN RAISE EXCEPTION 'TEST_FAILED: server-owned version did not allow the write'; END IF;

  SELECT updated_at INTO stored FROM sync_cas_probe WHERE id='QA-SYNTHETIC';
  IF stored <= previous THEN
    RAISE EXCEPTION 'TEST_FAILED: server-owned version did not advance';
  END IF;
END;
$$;

-- A far-future client candidate does not block sync and is not stored.
DO $$
DECLARE
  token text;
  stored timestamptz;
BEGIN
  SELECT updated_at::text INTO token FROM sync_cas_probe WHERE id='QA-SYNTHETIC';
  PERFORM set_config('request.method', 'PATCH', true);
  PERFORM set_config('request.path', '/rest/v1/sync_cas_probe', true);
  PERFORM set_config('request.headers', jsonb_build_object(
    'x-sync-code', 'QA-SYNTHETIC',
    'x-sync-expected-updated-at', token
  )::text, true);

  UPDATE sync_cas_probe SET data='{"value":7}', updated_at='2999-01-01T00:00:00Z'
  WHERE id='QA-SYNTHETIC' AND updated_at=token::timestamptz;

  IF NOT FOUND THEN RAISE EXCEPTION 'TEST_FAILED: far-future candidate blocked a valid PATCH'; END IF;

  SELECT updated_at INTO stored FROM sync_cas_probe WHERE id='QA-SYNTHETIC';
  IF stored >= '2999-01-01T00:00:00Z'::timestamptz THEN
    RAISE EXCEPTION 'TEST_FAILED: client far-future value was stored';
  END IF;
END;
$$;

-- Existing row with far-future updated_at: monotonicity preserved (advances by
-- 1 microsecond), row remains writable, no overflow. Seed via direct SQL
-- (trigger disabled for deterministic setup; the PATCH under test exercises it).
RESET ROLE;
ALTER TABLE sync_cas_probe DISABLE TRIGGER sync_cas_probe_guard;
INSERT INTO sync_cas_probe(id, data, updated_at)
VALUES ('QA-FUTURE', '{"value":1}', '2999-01-01T00:00:00Z');
ALTER TABLE sync_cas_probe ENABLE TRIGGER sync_cas_probe_guard;
SET LOCAL ROLE anon;
DO $$
DECLARE
  stored timestamptz;
BEGIN
  PERFORM set_config('request.method', 'PATCH', true);
  PERFORM set_config('request.path', '/rest/v1/sync_cas_probe', true);
  PERFORM set_config('request.headers', jsonb_build_object(
    'x-sync-code', 'QA-FUTURE',
    'x-sync-expected-updated-at', '2999-01-01T00:00:00Z'
  )::text, true);

  UPDATE sync_cas_probe SET data='{"value":2}', updated_at=clock_timestamp()
  WHERE id='QA-FUTURE' AND updated_at='2999-01-01T00:00:00Z'::timestamptz;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'TEST_FAILED: far-future row was not writable (visible=%, ts=%)',
      (SELECT count(*) FROM sync_cas_probe WHERE id='QA-FUTURE'),
      (SELECT updated_at::text FROM sync_cas_probe WHERE id='QA-FUTURE');
  END IF;

  SELECT updated_at INTO stored FROM sync_cas_probe WHERE id='QA-FUTURE';
  IF stored <> '2999-01-01T00:00:00.000001Z'::timestamptz THEN
    RAISE EXCEPTION 'TEST_FAILED: far-future row did not advance by 1 microsecond, got %', stored;
  END IF;
END;
$$;

-- Overflow regression: a row already at timestamptz max produces a deterministic
-- SYNC_CAS_VERSION_OVERFLOW, does not corrupt data. Seed via direct SQL
-- (trigger disabled for deterministic setup; the PATCH under test exercises it).
RESET ROLE;
ALTER TABLE sync_cas_probe DISABLE TRIGGER sync_cas_probe_guard;
INSERT INTO sync_cas_probe(id, data, updated_at)
VALUES ('QA-OVERFLOW', '{"value":1}', '294276-12-31 23:59:59.999999+00'::timestamptz);
ALTER TABLE sync_cas_probe ENABLE TRIGGER sync_cas_probe_guard;
SET LOCAL ROLE anon;
DO $$
BEGIN
  PERFORM set_config('request.method', 'PATCH', true);
  PERFORM set_config('request.path', '/rest/v1/sync_cas_probe', true);
  PERFORM set_config('request.headers', jsonb_build_object(
    'x-sync-code', 'QA-OVERFLOW',
    'x-sync-expected-updated-at', '294276-12-31 23:59:59.999999+00'
  )::text, true);

  BEGIN
    UPDATE sync_cas_probe SET data='{"value":2}', updated_at=clock_timestamp()
    WHERE id='QA-OVERFLOW';
    RAISE EXCEPTION 'TEST_FAILED: timestamptz overflow was not detected';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE 'SYNC_CAS_VERSION_OVERFLOW:%' THEN RAISE; END IF;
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
    UPDATE sync_cas_probe SET data='{"value":8}', updated_at=clock_timestamp()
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
  PERFORM set_config('request.method', 'PATCH', true);
  PERFORM set_config('request.headers', '{"x-sync-code":"WRONG-CODE","x-sync-expected-updated-at":"__NULL__"}', true);
  UPDATE sync_cas_probe SET data='{"value":9}', updated_at=clock_timestamp()
  WHERE id='QA-SYNTHETIC';
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 0 THEN RAISE EXCEPTION 'TEST_FAILED: wrong sync code updated a row'; END IF;
END;
$$;

-- An arbitrary Data API role is guarded too: the gate is context-based, not a
-- role blacklist. POST still requires the client upgrade.
RESET ROLE;
SET LOCAL ROLE sync_untrusted_probe;
SELECT set_config('request.method', 'POST', true);
SELECT set_config('request.headers', '{"x-sync-code":"QA-SYNTHETIC"}', true);
DO $$
BEGIN
  BEGIN
    INSERT INTO sync_cas_probe(id, data) VALUES ('QA-SYNTHETIC', '{"value":90}')
    ON CONFLICT (id) DO UPDATE SET data=EXCLUDED.data, updated_at=clock_timestamp();
    RAISE EXCEPTION 'TEST_FAILED: arbitrary role legacy upsert unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE 'SYNC_CLIENT_UPGRADE_REQUIRED:%' THEN RAISE; END IF;
  END;
END;
$$;

-- The authenticated Data API role is guarded too if it gains a row policy.
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT set_config('request.method', 'POST', true);
SELECT set_config('request.headers', '{"x-sync-code":"QA-SYNTHETIC"}', true);
DO $$
BEGIN
  BEGIN
    INSERT INTO sync_cas_probe(id, data) VALUES ('QA-SYNTHETIC', '{"value":91}')
    ON CONFLICT (id) DO UPDATE SET data=EXCLUDED.data, updated_at=clock_timestamp();
    RAISE EXCEPTION 'TEST_FAILED: authenticated legacy upsert unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE 'SYNC_CLIENT_UPGRADE_REQUIRED:%' THEN RAISE; END IF;
  END;
END;
$$;

-- service_role is NOT trusted merely by role name. With a full Data API context
-- it must satisfy the same CAS rules; without an expected-version token the
-- write is rejected.
RESET ROLE;
SET LOCAL ROLE service_role;
SELECT set_config('request.method', 'PATCH', true);
SELECT set_config('request.path', '/sync', true);
SELECT set_config('request.headers', '{"x-sync-code":"QA-SYNTHETIC"}', true);
DO $$
BEGIN
  BEGIN
    UPDATE sync_cas_probe SET data='{"value":10}', updated_at=clock_timestamp()
    WHERE id='QA-SYNTHETIC';
    RAISE EXCEPTION 'TEST_FAILED: service_role with full Data API context bypassed CAS';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE 'SYNC_CAS_TOKEN_REQUIRED:%' THEN RAISE; END IF;
  END;
END;
$$;

-- service_role with partial Data API context is also untrusted (fail-closed).
RESET ROLE;
SET LOCAL ROLE service_role;
SELECT set_config('request.method', 'PATCH', true);
SELECT set_config('request.path', NULL, true);
SELECT set_config('request.headers', NULL, true);
DO $$
BEGIN
  BEGIN
    UPDATE sync_cas_probe SET data='{"value":10}', updated_at=clock_timestamp()
    WHERE id='QA-SYNTHETIC';
    RAISE EXCEPTION 'TEST_FAILED: service_role with partial context bypassed CAS';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE 'SYNC_CAS_%' THEN RAISE; END IF;
  END;
END;
$$;
RESET ROLE;

-- service_role direct SQL (no Data API context) remains trusted maintenance.
RESET ROLE;
SET LOCAL ROLE service_role;
RESET request.method;
RESET request.path;
RESET request.headers;

UPDATE sync_cas_probe SET data='{"value":10}', updated_at=clock_timestamp()
WHERE id='QA-SYNTHETIC';
DO $$
BEGIN
  IF (SELECT data ->> 'value' FROM sync_cas_probe WHERE id='QA-SYNTHETIC') <> '10' THEN
    RAISE EXCEPTION 'TEST_FAILED: service_role direct SQL maintenance update did not succeed';
  END IF;
END;
$$;

-- Context gate: any partially established Data API context is untrusted.
-- All 7 non-empty subsets of {request.method, request.path, request.headers}
-- must be rejected as untrusted; only all-three-absent is trusted direct SQL.
RESET ROLE;
SET LOCAL ROLE anon;

-- 1) method only
SELECT set_config('request.method', 'PATCH', true);
RESET request.path;
RESET request.headers;
DO $$
DECLARE affected integer;
BEGIN
  BEGIN
    UPDATE sync_cas_probe SET data='{"value":11}', updated_at=clock_timestamp() WHERE id='QA-SYNTHETIC';
    GET DIAGNOSTICS affected = ROW_COUNT;
    IF affected > 0 THEN RAISE EXCEPTION 'TEST_FAILED: partial context (method only) treated as trusted'; END IF;
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE 'SYNC_CAS_%' THEN RAISE; END IF;
  WHEN invalid_text_representation THEN NULL;
  END;
END;
$$;

-- 2) path only
RESET request.method;
SELECT set_config('request.path', '/rest/v1/sync', true);
RESET request.headers;
DO $$
DECLARE affected integer;
BEGIN
  BEGIN
    UPDATE sync_cas_probe SET data='{"value":11}', updated_at=clock_timestamp() WHERE id='QA-SYNTHETIC';
    GET DIAGNOSTICS affected = ROW_COUNT;
    IF affected > 0 THEN RAISE EXCEPTION 'TEST_FAILED: partial context (path only) treated as trusted'; END IF;
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE 'SYNC_CAS_%' AND SQLERRM NOT LIKE 'SYNC_CLIENT_%' THEN RAISE; END IF;
  WHEN invalid_text_representation THEN NULL;
  END;
END;
$$;

-- 3) headers only
RESET request.method;
RESET request.path;
SELECT set_config('request.headers', '{"x-sync-code":"QA-SYNTHETIC"}', true);
DO $$
BEGIN
  BEGIN
    UPDATE sync_cas_probe SET data='{"value":11}', updated_at=clock_timestamp() WHERE id='QA-SYNTHETIC';
    RAISE EXCEPTION 'TEST_FAILED: partial context (headers only) treated as trusted';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE 'SYNC_CAS_%' AND SQLERRM NOT LIKE 'SYNC_CLIENT_%' THEN RAISE; END IF;
  END;
END;
$$;

-- 4) method + path
SELECT set_config('request.method', 'PATCH', true);
SELECT set_config('request.path', '/rest/v1/sync', true);
RESET request.headers;
DO $$
DECLARE affected integer;
BEGIN
  BEGIN
    UPDATE sync_cas_probe SET data='{"value":11}', updated_at=clock_timestamp() WHERE id='QA-SYNTHETIC';
    GET DIAGNOSTICS affected = ROW_COUNT;
    IF affected > 0 THEN RAISE EXCEPTION 'TEST_FAILED: partial context (method+path) treated as trusted'; END IF;
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE 'SYNC_CAS_%' THEN RAISE; END IF;
  WHEN invalid_text_representation THEN NULL;
  END;
END;
$$;

-- 5) method + headers
SELECT set_config('request.method', 'PATCH', true);
SELECT set_config('request.path', NULL, true);
SELECT set_config('request.headers', '{"x-sync-code":"QA-SYNTHETIC"}', true);
DO $$
BEGIN
  BEGIN
    UPDATE sync_cas_probe SET data='{"value":11}', updated_at=clock_timestamp() WHERE id='QA-SYNTHETIC';
    RAISE EXCEPTION 'TEST_FAILED: partial context (method+headers) treated as trusted';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE 'SYNC_CAS_%' THEN RAISE; END IF;
  WHEN invalid_text_representation THEN NULL;
  END;
END;
$$;

-- 6) path + headers
RESET request.method;
SELECT set_config('request.path', '/rest/v1/sync', true);
SELECT set_config('request.headers', '{"x-sync-code":"QA-SYNTHETIC"}', true);
DO $$
BEGIN
  BEGIN
    UPDATE sync_cas_probe SET data='{"value":11}', updated_at=clock_timestamp() WHERE id='QA-SYNTHETIC';
    RAISE EXCEPTION 'TEST_FAILED: partial context (path+headers) treated as trusted';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE 'SYNC_CAS_%' AND SQLERRM NOT LIKE 'SYNC_CLIENT_%' THEN RAISE; END IF;
  END;
END;
$$;

-- 7) all three set with empty/invalid values still fail closed.
SELECT set_config('request.method', 'PATCH', true);
SELECT set_config('request.path', '/rest/v1/sync', true);
SELECT set_config('request.headers', '', true);
DO $$
DECLARE affected integer;
BEGIN
  BEGIN
    UPDATE sync_cas_probe SET data='{"value":12}', updated_at=clock_timestamp() WHERE id='QA-SYNTHETIC';
    GET DIAGNOSTICS affected = ROW_COUNT;
    IF affected > 0 THEN RAISE EXCEPTION 'TEST_FAILED: empty headers in full context treated as trusted'; END IF;
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE 'SYNC_CAS_TOKEN_REQUIRED:%' THEN RAISE; END IF;
  WHEN invalid_text_representation THEN NULL;
  END;
END;
$$;

SELECT set_config('request.headers', 'not-json', true);
DO $$
DECLARE affected integer;
BEGIN
  BEGIN
    UPDATE sync_cas_probe SET data='{"value":12}', updated_at=clock_timestamp() WHERE id='QA-SYNTHETIC';
    GET DIAGNOSTICS affected = ROW_COUNT;
    IF affected > 0 THEN RAISE EXCEPTION 'TEST_FAILED: invalid headers in full context treated as trusted'; END IF;
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE 'SYNC_CAS_HEADERS_INVALID:%' THEN RAISE; END IF;
  WHEN invalid_text_representation THEN NULL;
  END;
END;
$$;

ROLLBACK;

SELECT 'sync CAS hardening SQL assertions passed; transaction rolled back' AS result;
