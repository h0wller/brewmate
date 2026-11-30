DO $test$
DECLARE
  client_role text;
  privilege_name text;
  default_privilege_count integer;
  sync_owner name;
BEGIN
  -- Effective table privileges include direct grants, inherited memberships
  -- and PUBLIC. Keep the existing browser contract deliberately narrow.
  FOREACH client_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    FOREACH privilege_name IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE'] LOOP
      IF NOT has_table_privilege(client_role, 'public.sync', privilege_name) THEN
        RAISE EXCEPTION '% must retain % on public.sync', client_role, privilege_name;
      END IF;
    END LOOP;

    FOREACH privilege_name IN ARRAY ARRAY['DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN'] LOOP
      IF has_table_privilege(client_role, 'public.sync', privilege_name) THEN
        RAISE EXCEPTION '% must not have effective % on public.sync', client_role, privilege_name;
      END IF;
    END LOOP;

    IF has_schema_privilege(client_role, 'public', 'CREATE') THEN
      RAISE EXCEPTION '% must not have CREATE on schema public', client_role;
    END IF;
    IF NOT has_schema_privilege(client_role, 'public', 'USAGE') THEN
      RAISE EXCEPTION '% must retain USAGE on schema public', client_role;
    END IF;
  END LOOP;

  -- Direct ACL inspection catches unexpected grantors/grant options and
  -- privileges assigned to PUBLIC or a client role.
  IF EXISTS (
    SELECT 1
    FROM pg_class c
    CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) a
    WHERE c.oid = 'public.sync'::regclass
      AND a.grantee IN (0, 'anon'::regrole::oid, 'authenticated'::regrole::oid)
      AND a.privilege_type NOT IN ('SELECT', 'INSERT', 'UPDATE')
  ) THEN
    RAISE EXCEPTION 'public.sync ACL contains an unexpected PUBLIC/client privilege';
  END IF;

  -- No client-facing/default PUBLIC grants should silently widen access to
  -- future tables in public. This checks catalog state, not just current table.
  IF EXISTS (
    SELECT 1
    FROM pg_default_acl d
    CROSS JOIN LATERAL aclexplode(d.defaclacl) a
    WHERE d.defaclnamespace = 'public'::regnamespace
      AND d.defaclobjtype = 'r'
      AND a.grantee IN (0, 'anon'::regrole::oid, 'authenticated'::regrole::oid)
      AND a.privilege_type IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN')
  ) THEN
    RAISE EXCEPTION 'public schema default table ACL grants privileges to PUBLIC or API client roles';
  END IF;

  -- Explicit role membership audit: prevent privilege inheritance via roles
  -- other than the expected PostgREST authenticator -> API role path.
  IF EXISTS (
    SELECT 1
    FROM pg_auth_members m
    JOIN pg_roles granted_role ON granted_role.oid = m.roleid
    JOIN pg_roles member_role ON member_role.oid = m.member
    WHERE member_role.rolname IN ('anon', 'authenticated')
      AND granted_role.rolname NOT IN ('pg_read_all_data', 'pg_write_all_data')
  ) THEN
    RAISE EXCEPTION 'anon/authenticated unexpectedly inherit another role';
  END IF;

  -- The roles must not gain EXECUTE through PUBLIC or explicit grants on
  -- non-system functions. Built-in/system functions retain PostgreSQL defaults.
  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
      AND (
        has_function_privilege('anon', p.oid, 'EXECUTE')
        OR has_function_privilege('authenticated', p.oid, 'EXECUTE')
      )
      AND EXISTS (
        SELECT 1
        FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
        WHERE a.grantee = 0
           OR a.grantee IN ('anon'::regrole::oid, 'authenticated'::regrole::oid)
      )
  ) THEN
    RAISE EXCEPTION 'PUBLIC/anon/authenticated has direct EXECUTE grant on an application function';
  END IF;

  -- The sync table owner is recorded and asserted to be a non-client role.
  SELECT r.rolname INTO sync_owner
  FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner
  WHERE c.oid = 'public.sync'::regclass;

  IF sync_owner IS NULL OR sync_owner IN ('anon', 'authenticated', 'service_role') THEN
    RAISE EXCEPTION 'public.sync must be owned by a dedicated non-client role; actual owner: %', sync_owner;
  END IF;

  -- The privileged service role remains able to perform maintenance.
  IF NOT has_table_privilege('service_role', 'public.sync', 'TRUNCATE')
     OR NOT has_table_privilege('service_role', 'public.sync', 'DELETE')
     OR NOT has_table_privilege('service_role', 'public.sync', 'TRIGGER')
     OR NOT has_table_privilege('service_role', 'public.sync', 'MAINTAIN') THEN
    RAISE EXCEPTION 'service_role maintenance privileges must remain available';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'sync'
      AND roles @> ARRAY['anon']::name[]
      AND cmd IN ('ALL', 'DELETE')
  ) THEN
    RAISE EXCEPTION 'public.sync must not expose an anon ALL/DELETE row policy';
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
