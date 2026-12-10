-- C1 (#146/#158): catalog, ACL and generation checks for the disposable
-- protected dataset prepared by protected_dataset_fixture.sql.
--
-- Run only against the disposable PostgreSQL container from
-- run_postgrest_integration.sh. The whole test is transaction-scoped and rolled
-- back, so the provisioned fixture rows remain unchanged for the HTTP test.

BEGIN;

DO $catalog$
DECLARE
  table_owner name;
  rls_enabled boolean;
  policy_count integer;
  client_role text;
  privilege_name text;
BEGIN
  SELECT pg_get_userbyid(c.relowner), c.relrowsecurity
    INTO table_owner, rls_enabled
  FROM pg_class c
  WHERE c.oid = 'public.protected_dataset'::regclass;

  IF table_owner IS NULL OR table_owner IN ('anon', 'authenticated', 'service_role') THEN
    RAISE EXCEPTION 'TEST_FAILED: protected_dataset must be owned by a trusted non-client role; actual: %', table_owner;
  END IF;

  IF NOT rls_enabled THEN
    RAISE EXCEPTION 'TEST_FAILED: protected_dataset must have RLS enabled';
  END IF;

  SELECT count(*) INTO policy_count
  FROM pg_policies
  WHERE schemaname = 'public' AND tablename = 'protected_dataset';

  IF policy_count <> 1 THEN
    RAISE EXCEPTION 'TEST_FAILED: protected_dataset must have exactly one policy; found %', policy_count;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'protected_dataset'
      AND policyname = 'protected_dataset_select_by_code'
      AND cmd = 'SELECT'
      AND roles @> ARRAY['anon']::name[]
      AND qual LIKE '%x-protected-code%'
  ) THEN
    RAISE EXCEPTION 'TEST_FAILED: protected_dataset read policy must be anon SELECT scoped by x-protected-code';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'protected_dataset'
      AND (
        cmd <> 'SELECT'
        OR roles @> ARRAY['authenticated']::name[]
        OR roles @> ARRAY['service_role']::name[]
        OR NOT (roles @> ARRAY['anon']::name[])
      )
  ) THEN
    RAISE EXCEPTION 'TEST_FAILED: protected_dataset must not have client write policies or non-anon roles';
  END IF;

  -- No PUBLIC/authenticated/service_role ACL entry; anon gets only SELECT
  -- without grant option. This is the explicit revoke of the application-owner
  -- defaults, including the service_role ALL default that survives #81.
  IF EXISTS (
    SELECT 1
    FROM pg_class c
    CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) a
    WHERE c.oid = 'public.protected_dataset'::regclass
      AND a.grantee IN (0, 'authenticated'::regrole::oid, 'service_role'::regrole::oid)
  ) THEN
    RAISE EXCEPTION 'TEST_FAILED: protected_dataset ACL grants PUBLIC/authenticated/service_role';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_class c
    CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) a
    WHERE c.oid = 'public.protected_dataset'::regclass
      AND a.grantee = 'anon'::regrole::oid
      AND (a.privilege_type <> 'SELECT' OR a.is_grantable)
  ) THEN
    RAISE EXCEPTION 'TEST_FAILED: anon must hold only non-grantable SELECT on protected_dataset';
  END IF;

  IF NOT has_table_privilege('anon', 'public.protected_dataset', 'SELECT') THEN
    RAISE EXCEPTION 'TEST_FAILED: anon must retain scoped SELECT on protected_dataset';
  END IF;

  FOREACH client_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    FOREACH privilege_name IN ARRAY ARRAY['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN'] LOOP
      IF has_table_privilege(client_role::name, 'public.protected_dataset', privilege_name) THEN
        RAISE EXCEPTION 'TEST_FAILED: % must not have % on protected_dataset', client_role, privilege_name;
      END IF;
    END LOOP;
  END LOOP;

  IF has_table_privilege('authenticated', 'public.protected_dataset', 'SELECT')
     OR has_table_privilege('service_role', 'public.protected_dataset', 'SELECT') THEN
    RAISE EXCEPTION 'TEST_FAILED: authenticated/service_role must not read protected_dataset in C1';
  END IF;

  IF has_function_privilege('anon', 'public.protected_dataset_generation_guard()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.protected_dataset_generation_guard()', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.protected_dataset_generation_guard()', 'EXECUTE') THEN
    RAISE EXCEPTION 'TEST_FAILED: protected_dataset trigger function must not be executable by API roles';
  END IF;

  -- The checked-in bootstrap creates a service_role table default for the
  -- application owner. Assert that the environment really has it, so the
  -- fixture's explicit table revoke is meaningful rather than accidental.
  IF NOT EXISTS (
    SELECT 1
    FROM pg_default_acl d
    CROSS JOIN LATERAL aclexplode(d.defaclacl) a
    WHERE d.defaclrole = 'postgres'::regrole
      AND d.defaclnamespace = 'public'::regnamespace
      AND d.defaclobjtype = 'r'
      AND a.grantee = 'service_role'::regrole::oid
      AND a.privilege_type = 'INSERT'
  ) THEN
    RAISE EXCEPTION 'TEST_FAILED: expected the checked-in service_role table default to exist';
  END IF;
END;
$catalog$;

DO $provision$
DECLARE
  alpha public.protected_dataset%ROWTYPE;
  beta public.protected_dataset%ROWTYPE;
BEGIN
  SELECT * INTO alpha
  FROM public.protected_dataset
  WHERE code = 'QA-PROTECTED-DATASET';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'TEST_FAILED: trusted provisioning did not create QA-PROTECTED-DATASET';
  END IF;
  IF alpha.generation <> 1 THEN
    RAISE EXCEPTION 'TEST_FAILED: initial generation must be 1, got %', alpha.generation;
  END IF;
  IF alpha.data IS DISTINCT FROM '{"schema":"protected-v1","sentinel":"alpha"}'::jsonb THEN
    RAISE EXCEPTION 'TEST_FAILED: initial protected data changed: %', alpha.data;
  END IF;
  IF alpha.updated_at IS NULL
     OR alpha.updated_at <= '-infinity'::timestamptz
     OR alpha.updated_at >= 'infinity'::timestamptz THEN
    RAISE EXCEPTION 'TEST_FAILED: initial updated_at must be finite and server-owned';
  END IF;

  SELECT * INTO beta
  FROM public.protected_dataset
  WHERE code = 'QA-PROTECTED-OTHER';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'TEST_FAILED: trusted provisioning did not create QA-PROTECTED-OTHER';
  END IF;
  IF beta.generation <> 1 THEN
    RAISE EXCEPTION 'TEST_FAILED: initial generation must be 1, got %', beta.generation;
  END IF;
  IF beta.data IS DISTINCT FROM '{"schema":"protected-v1","sentinel":"beta"}'::jsonb THEN
    RAISE EXCEPTION 'TEST_FAILED: second protected row data changed: %', beta.data;
  END IF;
END;
$provision$;

-- Trusted provisioning is direct owner SQL, not a client API. A candidate
-- updated_at is ignored and replaced by the server timestamp.
DO $trusted_insert$
DECLARE
  started_at timestamptz := clock_timestamp();
  inserted public.protected_dataset%ROWTYPE;
BEGIN
  INSERT INTO public.protected_dataset (code, generation, data, updated_at)
  VALUES ('QA-PROTECTED-PROVISION', 1, '{"schema":"protected-v1","sentinel":"provision"}'::jsonb, 'infinity')
  RETURNING * INTO inserted;

  IF inserted.generation <> 1 THEN
    RAISE EXCEPTION 'TEST_FAILED: trusted provisioning generation was not 1';
  END IF;
  IF inserted.updated_at = 'infinity'::timestamptz OR inserted.updated_at < started_at THEN
    RAISE EXCEPTION 'TEST_FAILED: trusted provisioning did not receive a server-owned finite updated_at';
  END IF;
END;
$trusted_insert$;

-- Initial provisioning is the only INSERT generation accepted.
DO $invalid_insert$
DECLARE
  candidate integer;
  candidate_code text;
BEGIN
  FOREACH candidate IN ARRAY ARRAY[0, 2] LOOP
    candidate_code := 'QA-PROTECTED-INVALID-' || candidate::text;
    BEGIN
      INSERT INTO public.protected_dataset (code, generation, data)
      VALUES (candidate_code, candidate, '{"tampered":true}'::jsonb);
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM NOT LIKE 'PROTECTED_GENERATION_INVALID:%' THEN
        RAISE;
      END IF;
    END;

    IF EXISTS (SELECT 1 FROM public.protected_dataset WHERE code = candidate_code) THEN
      RAISE EXCEPTION 'TEST_FAILED: invalid generation insert was stored';
    END IF;
  END LOOP;
END;
$invalid_insert$;

-- A trusted UPDATE must advance by exactly one; same/lower/skipped generation
-- values are rejected and leave the row unchanged.
DO $generation_update$
DECLARE
  before_row public.protected_dataset%ROWTYPE;
  after_row public.protected_dataset%ROWTYPE;
  current_row public.protected_dataset%ROWTYPE;
  candidate integer;
BEGIN
  SELECT * INTO before_row
  FROM public.protected_dataset
  WHERE code = 'QA-PROTECTED-DATASET';

  UPDATE public.protected_dataset
  SET generation = before_row.generation + 1,
      data = '{"schema":"protected-v1","sentinel":"alpha","revision":2}'::jsonb,
      updated_at = 'infinity'::timestamptz
  WHERE code = 'QA-PROTECTED-DATASET';

  SELECT * INTO after_row
  FROM public.protected_dataset
  WHERE code = 'QA-PROTECTED-DATASET';

  IF after_row.generation <> before_row.generation + 1 THEN
    RAISE EXCEPTION 'TEST_FAILED: trusted update did not advance generation';
  END IF;
  IF after_row.updated_at <= before_row.updated_at OR after_row.updated_at = 'infinity'::timestamptz THEN
    RAISE EXCEPTION 'TEST_FAILED: trusted update did not advance server-owned updated_at';
  END IF;
  IF after_row.data IS DISTINCT FROM '{"schema":"protected-v1","sentinel":"alpha","revision":2}'::jsonb THEN
    RAISE EXCEPTION 'TEST_FAILED: trusted update data was not stored';
  END IF;

  FOREACH candidate IN ARRAY ARRAY[after_row.generation, after_row.generation - 1, after_row.generation + 2] LOOP
    BEGIN
      UPDATE public.protected_dataset
      SET generation = candidate,
          data = '{"tampered":true}'::jsonb
      WHERE code = 'QA-PROTECTED-DATASET';
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM NOT LIKE 'PROTECTED_GENERATION_NOT_ADVANCED:%' THEN
        RAISE;
      END IF;
    END;

    SELECT * INTO current_row
    FROM public.protected_dataset
    WHERE code = 'QA-PROTECTED-DATASET';

    IF current_row.code IS DISTINCT FROM after_row.code
       OR current_row.generation IS DISTINCT FROM after_row.generation
       OR current_row.data IS DISTINCT FROM after_row.data
       OR current_row.updated_at IS DISTINCT FROM after_row.updated_at THEN
      RAISE EXCEPTION 'TEST_FAILED: rejected generation update changed the row';
    END IF;
  END LOOP;
END;
$generation_update$;

-- Real anon role: the header scopes the read; it is not authentication.
SET LOCAL ROLE anon;

SELECT set_config('request.headers', '{"x-protected-code":"QA-PROTECTED-DATASET"}', true);
DO $anon_scope_alpha$
DECLARE
  visible integer;
BEGIN
  SELECT count(*) INTO visible
  FROM public.protected_dataset
  WHERE code = 'QA-PROTECTED-DATASET';

  IF visible <> 1 THEN
    RAISE EXCEPTION 'TEST_FAILED: matching x-protected-code must read its protected row';
  END IF;

  SELECT count(*) INTO visible
  FROM public.protected_dataset
  WHERE code = 'QA-PROTECTED-OTHER';

  IF visible <> 0 THEN
    RAISE EXCEPTION 'TEST_FAILED: x-protected-code exposed another protected row';
  END IF;
END;
$anon_scope_alpha$;

SELECT set_config('request.headers', '{"x-protected-code":"QA-PROTECTED-OTHER"}', true);
DO $anon_scope_beta$
DECLARE
  visible integer;
BEGIN
  SELECT count(*) INTO visible
  FROM public.protected_dataset
  WHERE code = 'QA-PROTECTED-OTHER';

  IF visible <> 1 THEN
    RAISE EXCEPTION 'TEST_FAILED: second x-protected-code must read its protected row';
  END IF;

  SELECT count(*) INTO visible
  FROM public.protected_dataset
  WHERE code = 'QA-PROTECTED-DATASET';

  IF visible <> 0 THEN
    RAISE EXCEPTION 'TEST_FAILED: second x-protected-code exposed the first protected row';
  END IF;
END;
$anon_scope_beta$;

SELECT set_config('request.headers', '{}', true);
DO $anon_scope_missing$
DECLARE
  visible integer;
BEGIN
  SELECT count(*) INTO visible FROM public.protected_dataset;
  IF visible <> 0 THEN
    RAISE EXCEPTION 'TEST_FAILED: missing x-protected-code exposed protected rows';
  END IF;
END;
$anon_scope_missing$;

RESET ROLE;

-- Direct SQL is a second real-role check alongside the HTTP suite. Every
-- client role must be denied writes at the grant boundary.
SET LOCAL ROLE anon;
DO $anon_writes$
BEGIN
  BEGIN
    INSERT INTO public.protected_dataset (code, generation, data)
    VALUES ('QA-PROTECTED-ANON-INSERT', 1, '{"tampered":true}'::jsonb);
    RAISE EXCEPTION 'TEST_FAILED: anon INSERT succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    UPDATE public.protected_dataset SET data = '{"tampered":true}'::jsonb
    WHERE code = 'QA-PROTECTED-DATASET';
    RAISE EXCEPTION 'TEST_FAILED: anon UPDATE succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    DELETE FROM public.protected_dataset WHERE code = 'QA-PROTECTED-DATASET';
    RAISE EXCEPTION 'TEST_FAILED: anon DELETE succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    TRUNCATE public.protected_dataset;
    RAISE EXCEPTION 'TEST_FAILED: anon TRUNCATE succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$anon_writes$;
RESET ROLE;

SET LOCAL ROLE authenticated;
DO $authenticated_writes$
BEGIN
  BEGIN
    INSERT INTO public.protected_dataset (code, generation, data)
    VALUES ('QA-PROTECTED-AUTHENTICATED-INSERT', 1, '{"tampered":true}'::jsonb);
    RAISE EXCEPTION 'TEST_FAILED: authenticated INSERT succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    UPDATE public.protected_dataset SET data = '{"tampered":true}'::jsonb
    WHERE code = 'QA-PROTECTED-DATASET';
    RAISE EXCEPTION 'TEST_FAILED: authenticated UPDATE succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    DELETE FROM public.protected_dataset WHERE code = 'QA-PROTECTED-DATASET';
    RAISE EXCEPTION 'TEST_FAILED: authenticated DELETE succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    TRUNCATE public.protected_dataset;
    RAISE EXCEPTION 'TEST_FAILED: authenticated TRUNCATE succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$authenticated_writes$;
RESET ROLE;

SET LOCAL ROLE service_role;
DO $service_role_writes$
BEGIN
  BEGIN
    INSERT INTO public.protected_dataset (code, generation, data)
    VALUES ('QA-PROTECTED-SERVICE-INSERT', 1, '{"tampered":true}'::jsonb);
    RAISE EXCEPTION 'TEST_FAILED: service_role INSERT succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    UPDATE public.protected_dataset SET data = '{"tampered":true}'::jsonb
    WHERE code = 'QA-PROTECTED-DATASET';
    RAISE EXCEPTION 'TEST_FAILED: service_role UPDATE succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    DELETE FROM public.protected_dataset WHERE code = 'QA-PROTECTED-DATASET';
    RAISE EXCEPTION 'TEST_FAILED: service_role DELETE succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    TRUNCATE public.protected_dataset;
    RAISE EXCEPTION 'TEST_FAILED: service_role TRUNCATE succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$service_role_writes$;
RESET ROLE;

DO $unchanged_after_denied_writes$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM public.protected_dataset
    WHERE code = 'QA-PROTECTED-DATASET'
      AND generation = 2
      AND data = '{"schema":"protected-v1","sentinel":"alpha","revision":2}'::jsonb
  ) THEN
    RAISE EXCEPTION 'TEST_FAILED: denied client writes changed the protected row';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.protected_dataset
    WHERE code = 'QA-PROTECTED-OTHER'
      AND generation = 1
      AND data = '{"schema":"protected-v1","sentinel":"beta"}'::jsonb
  ) THEN
    RAISE EXCEPTION 'TEST_FAILED: denied client writes changed the second protected row';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.protected_dataset
    WHERE code IN ('QA-PROTECTED-ANON-INSERT', 'QA-PROTECTED-AUTHENTICATED-INSERT', 'QA-PROTECTED-SERVICE-INSERT')
  ) THEN
    RAISE EXCEPTION 'TEST_FAILED: denied client INSERT created a protected row';
  END IF;
END;
$unchanged_after_denied_writes$;

ROLLBACK;

SELECT 'protected dataset ACL/generation fence passed; transaction rolled back' AS result;
