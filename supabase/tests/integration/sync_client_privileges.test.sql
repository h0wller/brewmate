DO $test$
DECLARE
  client_role text;
  privilege_name text;
  sync_owner name;
BEGIN
  -- Inspect direct ACL entries and reject grant options for client roles/PUBLIC.
  IF EXISTS (
    SELECT 1
    FROM pg_class c
    CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) a
    WHERE c.oid = 'public.sync'::regclass
      AND a.grantee IN (0, 'anon'::regrole::oid, 'authenticated'::regrole::oid)
      AND (
        a.grantee = 0
        OR a.grantee = 'authenticated'::regrole::oid
        OR (a.grantee = 'anon'::regrole::oid AND a.privilege_type NOT IN ('SELECT', 'INSERT', 'UPDATE'))
        OR a.is_grantable
      )
  ) THEN
    RAISE EXCEPTION 'public.sync ACL contains an unexpected PUBLIC/client privilege or grant option';
  END IF;

  -- The browser sync client uses the public anon key only. authenticated
  -- sync is intentionally unsupported until a user-scoped RLS contract exists.
  FOREACH privilege_name IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE'] LOOP
    IF NOT has_table_privilege('anon', 'public.sync', privilege_name) THEN
      RAISE EXCEPTION 'anon must retain % on public.sync', privilege_name;
    END IF;
  END LOOP;

  FOREACH privilege_name IN ARRAY ARRAY['DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN'] LOOP
    IF has_table_privilege('anon', 'public.sync', privilege_name) THEN
      RAISE EXCEPTION 'anon must not have effective % on public.sync', privilege_name;
    END IF;
  END LOOP;

  FOREACH privilege_name IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN'] LOOP
    IF has_table_privilege('authenticated', 'public.sync', privilege_name) THEN
      RAISE EXCEPTION 'authenticated must not have % on public.sync; authenticated sync is unsupported', privilege_name;
    END IF;
  END LOOP;

  FOREACH client_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF NOT has_schema_privilege(client_role, 'public', 'USAGE') THEN
      RAISE EXCEPTION '% must retain USAGE on schema public', client_role;
    END IF;
    IF has_schema_privilege(client_role, 'public', 'CREATE') THEN
      RAISE EXCEPTION '% must not have CREATE on schema public', client_role;
    END IF;

    IF EXISTS (
      SELECT 1 FROM pg_roles
      WHERE rolname = client_role
        AND (rolsuper OR rolcreaterole OR rolcreatedb OR rolcanlogin OR rolreplication OR rolbypassrls)
    ) THEN
      RAISE EXCEPTION '% has an unsafe role attribute', client_role;
    END IF;
  END LOOP;

  -- No role may be inherited by or set from anon/authenticated. The expected
  -- Supabase authenticator -> API-role SET path is intentionally the reverse.
  IF EXISTS (
    SELECT 1
    FROM pg_auth_members m
    WHERE m.member IN ('anon'::regrole, 'authenticated'::regrole)
  ) THEN
    RAISE EXCEPTION 'anon/authenticated must not be members of additional roles';
  END IF;

  IF NOT pg_has_role('authenticator', 'anon', 'SET')
     OR NOT pg_has_role('authenticator', 'authenticated', 'SET')
     OR pg_has_role('authenticator', 'anon', 'USAGE')
     OR pg_has_role('authenticator', 'authenticated', 'USAGE') THEN
    RAISE EXCEPTION 'PostgREST authenticator role switching must remain SET-only';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_namespace n
    CROSS JOIN LATERAL aclexplode(n.nspacl) a
    WHERE n.nspname = 'public'
      AND a.grantee IN (0, 'anon'::regrole::oid, 'authenticated'::regrole::oid)
      AND (a.privilege_type = 'CREATE' OR a.is_grantable)
  ) THEN
    RAISE EXCEPTION 'public schema ACL grants CREATE or grant option to PUBLIC/API roles';
  END IF;

  -- Effective EXECUTE includes direct, inherited and PUBLIC permissions.
  -- Trigger functions are excluded because PostgreSQL only invokes them as triggers.
  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prorettype <> 'trigger'::regtype
      AND (
        has_function_privilege('anon', p.oid, 'EXECUTE')
        OR has_function_privilege('authenticated', p.oid, 'EXECUTE')
      )
  ) THEN
    RAISE EXCEPTION 'anon/authenticated has effective EXECUTE on an exposed application function';
  END IF;

  -- Check stored defaults for objects created by the application migration
  -- owner. This covers global and public-schema defaults for tables,
  -- sequences, functions and types.
  IF EXISTS (
    SELECT 1
    FROM pg_default_acl d
    CROSS JOIN LATERAL aclexplode(d.defaclacl) a
    WHERE d.defaclrole = 'postgres'::regrole
      AND d.defaclnamespace IN (0, 'public'::regnamespace)
      AND a.grantee IN (0, 'anon'::regrole::oid, 'authenticated'::regrole::oid)
      AND (
        (d.defaclobjtype = 'r' AND a.privilege_type IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN'))
        OR (d.defaclobjtype = 'S' AND a.privilege_type IN ('SELECT', 'USAGE', 'UPDATE'))
        OR (d.defaclobjtype = 'f' AND a.privilege_type = 'EXECUTE')
        OR (d.defaclobjtype = 'T' AND a.privilege_type = 'USAGE')
      )
  ) THEN
    RAISE EXCEPTION 'postgres default ACLs still grant future public objects to PUBLIC/anon/authenticated';
  END IF;

  -- A global function default ACL entry must exist after revoking PostgreSQL's
  -- built-in PUBLIC EXECUTE default; otherwise newly-created public RPCs remain callable.
  IF NOT EXISTS (
    SELECT 1
    FROM pg_default_acl d
    WHERE d.defaclrole = 'postgres'::regrole
      AND d.defaclnamespace = 0
      AND d.defaclobjtype = 'f'
      AND NOT EXISTS (
        SELECT 1
        FROM aclexplode(d.defaclacl) a
        WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'
      )
  ) THEN
    RAISE EXCEPTION 'postgres global default EXECUTE for PUBLIC has not been revoked';
  END IF;

  SELECT pg_get_userbyid(c.relowner)::name INTO sync_owner
  FROM pg_class c
  WHERE c.oid = 'public.sync'::regclass;

  IF sync_owner IS NULL OR sync_owner IN ('anon', 'authenticated', 'service_role') THEN
    RAISE EXCEPTION 'public.sync must be owned by a non-client role; actual owner: %', sync_owner;
  END IF;

  -- service_role is a trusted platform principal: it keeps UPDATE (CAS-gated by
  -- enforce_sync_cas_write) and the non-destructive maintenance privileges, but
  -- destructive DML (DELETE/TRUNCATE) is revoked so a leaked key cannot rewrite a
  -- row via DELETE + INSERT over the Data API; owner-only direct SQL is the
  -- destructive-maintenance path.
  IF has_table_privilege('service_role', 'public.sync', 'DELETE')
     OR has_table_privilege('service_role', 'public.sync', 'TRUNCATE') THEN
    RAISE EXCEPTION 'service_role must not hold destructive privileges on public.sync';
  END IF;
  IF NOT has_table_privilege('service_role', 'public.sync', 'TRIGGER')
     OR NOT has_table_privilege('service_role', 'public.sync', 'MAINTAIN') THEN
    RAISE EXCEPTION 'service_role maintenance privileges must remain available';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'sync'
      AND (roles @> ARRAY['anon']::name[] AND cmd IN ('ALL', 'DELETE')
        OR roles @> ARRAY['authenticated']::name[])
  ) THEN
    RAISE EXCEPTION 'public.sync policies must remain anon-only and non-destructive';
  END IF;

  IF NOT (
    SELECT count(*) = 3
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'sync'
      AND roles @> ARRAY['anon']::name[]
      AND cmd IN ('SELECT', 'INSERT', 'UPDATE')
  ) THEN
    RAISE EXCEPTION 'public.sync must have distinct anon SELECT, INSERT and UPDATE policies';
  END IF;
END;
$test$;

-- Exercise the defaults on actual objects created after the least-privilege migration.
CREATE TABLE public.brewmate_default_acl_table_probe (id bigint);
DO $table_probe$
BEGIN
  IF has_table_privilege('anon', 'public.brewmate_default_acl_table_probe', 'SELECT')
     OR has_table_privilege('authenticated', 'public.brewmate_default_acl_table_probe', 'SELECT')
     OR has_table_privilege('anon', 'public.brewmate_default_acl_table_probe', 'INSERT')
     OR has_table_privilege('authenticated', 'public.brewmate_default_acl_table_probe', 'INSERT') THEN
    RAISE EXCEPTION 'new public tables must not inherit client table privileges';
  END IF;
END;
$table_probe$;
DROP TABLE public.brewmate_default_acl_table_probe;

CREATE SEQUENCE public.brewmate_default_acl_sequence_probe;
DO $sequence_probe$
BEGIN
  IF has_sequence_privilege('anon', 'public.brewmate_default_acl_sequence_probe', 'USAGE')
     OR has_sequence_privilege('authenticated', 'public.brewmate_default_acl_sequence_probe', 'USAGE') THEN
    RAISE EXCEPTION 'new public sequences must not inherit client privileges';
  END IF;
END;
$sequence_probe$;
DROP SEQUENCE public.brewmate_default_acl_sequence_probe;

CREATE FUNCTION public.brewmate_default_acl_function_probe()
RETURNS integer
LANGUAGE sql
IMMUTABLE
AS 'SELECT 1';
DO $function_probe$
BEGIN
  IF has_function_privilege('anon', 'public.brewmate_default_acl_function_probe()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.brewmate_default_acl_function_probe()', 'EXECUTE') THEN
    RAISE EXCEPTION 'new public functions must not inherit client/PUBLIC EXECUTE';
  END IF;
END;
$function_probe$;
DROP FUNCTION public.brewmate_default_acl_function_probe();
