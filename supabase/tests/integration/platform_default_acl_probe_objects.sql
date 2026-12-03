-- Executed by connecting directly as the disposable SUPERUSER supabase_admin.
-- This is intentionally a stronger and more faithful ownership model than
-- SET ROLE: it verifies current_user/session_user are the platform owner.

DO $identity$
DECLARE
  is_superuser boolean;
BEGIN
  SELECT rolsuper INTO is_superuser
  FROM pg_roles WHERE rolname = current_user;

  IF session_user <> 'supabase_admin'
     OR current_user <> 'supabase_admin'
     OR is_superuser IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'probe must connect directly as SUPERUSER supabase_admin';
  END IF;
END;
$identity$;

-- Extension-like relation in exposed public: default ACLs are applied by
-- the creator role; RLS is intentionally not enabled automatically.
CREATE TABLE public.platform_acl_probe_table (
  id integer PRIMARY KEY,
  payload text NOT NULL
);
INSERT INTO public.platform_acl_probe_table (id, payload)
VALUES (1, 'public-platform-owned-row');

-- A table with RLS enabled but no policies demonstrates the second control.
CREATE TABLE public.platform_acl_probe_rls (
  id integer PRIMARY KEY,
  payload text NOT NULL
);
INSERT INTO public.platform_acl_probe_rls (id, payload)
VALUES (1, 'must-not-be-visible');
ALTER TABLE public.platform_acl_probe_rls ENABLE ROW LEVEL SECURITY;

CREATE SEQUENCE public.platform_acl_probe_sequence;

-- A default owner-rights view and a security-invoker view both receive the
-- creator's table default ACL. Their base data is in a schema not exposed
-- to PostgREST and not accessible to anon/authenticated.
CREATE VIEW public.platform_acl_probe_view AS
  SELECT id, secret FROM platform_private.secrets;

CREATE VIEW public.platform_acl_probe_view_invoker
  WITH (security_invoker = true) AS
  SELECT id, secret FROM platform_private.secrets;

-- The definer function runs as the superuser owner and can read the
-- FORCE-RLS private table. The invoker function cannot.
CREATE FUNCTION public.platform_acl_probe_definer()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, platform_private
AS $function$
  SELECT secret FROM platform_private.secrets WHERE id = 1
$function$;

CREATE FUNCTION public.platform_acl_probe_invoker()
RETURNS text
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, platform_private
AS $function$
  SELECT secret FROM platform_private.secrets WHERE id = 1
$function$;

-- The same owner creating an object outside the schema-specific default ACL
-- does not give API roles table privileges there.
CREATE TABLE extensions.platform_acl_probe_unexposed (
  id integer PRIMARY KEY,
  payload text NOT NULL
);
INSERT INTO extensions.platform_acl_probe_unexposed (id, payload)
VALUES (1, 'not-in-api-schema');

DO $assertions$
DECLARE
  table_owner text;
  sequence_owner text;
  definer_owner text;
  invoker_owner text;
  view_options text[];
  api_role text;
  actual_privileges text[];
  has_grant_option boolean;
  expected_table_privileges constant text[] :=
    ARRAY['DELETE', 'INSERT', 'MAINTAIN', 'REFERENCES', 'SELECT', 'TRIGGER', 'TRUNCATE', 'UPDATE'];
  expected_sequence_privileges constant text[] :=
    ARRAY['SELECT', 'UPDATE', 'USAGE'];
  expected_function_privileges constant text[] := ARRAY['EXECUTE'];
BEGIN
  SELECT pg_get_userbyid(relowner) INTO table_owner
  FROM pg_class WHERE oid = 'public.platform_acl_probe_table'::regclass;

  SELECT pg_get_userbyid(relowner) INTO sequence_owner
  FROM pg_class WHERE oid = 'public.platform_acl_probe_sequence'::regclass;

  SELECT pg_get_userbyid(proowner) INTO definer_owner
  FROM pg_proc WHERE oid = 'public.platform_acl_probe_definer()'::regprocedure;

  SELECT pg_get_userbyid(proowner) INTO invoker_owner
  FROM pg_proc WHERE oid = 'public.platform_acl_probe_invoker()'::regprocedure;

  IF table_owner <> 'supabase_admin'
     OR sequence_owner <> 'supabase_admin'
     OR definer_owner <> 'supabase_admin'
     OR invoker_owner <> 'supabase_admin' THEN
    RAISE EXCEPTION 'created objects must be owned by supabase_admin';
  END IF;

  -- PostgreSQL 17's ALL maps to the observed production ACL sets:
  -- tables: arwdDxtm; sequences: rwU; functions: X.
  -- Assert exact API-role grants and reject unexpected grant options.
  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    SELECT array_agg(privilege_type ORDER BY privilege_type),
           COALESCE(bool_or(is_grantable), false)
    INTO actual_privileges, has_grant_option
    FROM aclexplode((
      SELECT relacl FROM pg_class
      WHERE oid = 'public.platform_acl_probe_table'::regclass
    ))
    WHERE grantee = (SELECT oid FROM pg_roles WHERE rolname = api_role);

    IF actual_privileges IS DISTINCT FROM expected_table_privileges
       OR has_grant_option THEN
      RAISE EXCEPTION 'unexpected table ACL for %: privileges %, grant option %',
        api_role, actual_privileges, has_grant_option;
    END IF;

    SELECT array_agg(privilege_type ORDER BY privilege_type),
           COALESCE(bool_or(is_grantable), false)
    INTO actual_privileges, has_grant_option
    FROM aclexplode((
      SELECT relacl FROM pg_class
      WHERE oid = 'public.platform_acl_probe_sequence'::regclass
    ))
    WHERE grantee = (SELECT oid FROM pg_roles WHERE rolname = api_role);

    IF actual_privileges IS DISTINCT FROM expected_sequence_privileges
       OR has_grant_option THEN
      RAISE EXCEPTION 'unexpected sequence ACL for %: privileges %, grant option %',
        api_role, actual_privileges, has_grant_option;
    END IF;

    SELECT array_agg(privilege_type ORDER BY privilege_type),
           COALESCE(bool_or(is_grantable), false)
    INTO actual_privileges, has_grant_option
    FROM aclexplode((
      SELECT proacl FROM pg_proc
      WHERE oid = 'public.platform_acl_probe_definer()'::regprocedure
    ))
    WHERE grantee = (SELECT oid FROM pg_roles WHERE rolname = api_role);

    IF actual_privileges IS DISTINCT FROM expected_function_privileges
       OR has_grant_option THEN
      RAISE EXCEPTION 'unexpected function ACL for %: privileges %, grant option %',
        api_role, actual_privileges, has_grant_option;
    END IF;
  END LOOP;

  IF has_table_privilege('anon', 'public.platform_acl_probe_table', 'SELECT') IS NOT TRUE
     OR has_table_privilege('authenticated', 'public.platform_acl_probe_table', 'SELECT') IS NOT TRUE
     OR has_table_privilege('anon', 'public.platform_acl_probe_table', 'INSERT') IS NOT TRUE
     OR has_table_privilege('authenticated', 'public.platform_acl_probe_table', 'UPDATE') IS NOT TRUE THEN
    RAISE EXCEPTION 'public table did not inherit expected API-role default ACLs';
  END IF;

  IF has_sequence_privilege('anon', 'public.platform_acl_probe_sequence', 'USAGE') IS NOT TRUE
     OR has_sequence_privilege('authenticated', 'public.platform_acl_probe_sequence', 'SELECT') IS NOT TRUE
     OR has_sequence_privilege('service_role', 'public.platform_acl_probe_sequence', 'UPDATE') IS NOT TRUE THEN
    RAISE EXCEPTION 'public sequence did not inherit expected API-role default ACLs';
  END IF;

  IF has_table_privilege('anon', 'public.platform_acl_probe_view', 'SELECT') IS NOT TRUE
     OR has_table_privilege('authenticated', 'public.platform_acl_probe_view_invoker', 'SELECT') IS NOT TRUE THEN
    RAISE EXCEPTION 'public views did not inherit expected API-role default ACLs';
  END IF;

  IF has_function_privilege('anon', 'public.platform_acl_probe_definer()', 'EXECUTE') IS NOT TRUE
     OR has_function_privilege('authenticated', 'public.platform_acl_probe_invoker()', 'EXECUTE') IS NOT TRUE THEN
    RAISE EXCEPTION 'public functions did not inherit expected API-role EXECUTE';
  END IF;

  IF (SELECT relrowsecurity FROM pg_class
      WHERE oid = 'public.platform_acl_probe_table'::regclass) THEN
    RAISE EXCEPTION 'plain platform-owned table unexpectedly has RLS enabled';
  END IF;

  IF (SELECT NOT relrowsecurity FROM pg_class
      WHERE oid = 'public.platform_acl_probe_rls'::regclass) THEN
    RAISE EXCEPTION 'RLS probe table must have RLS enabled';
  END IF;

  IF has_schema_privilege('anon', 'platform_private', 'USAGE')
     OR has_table_privilege('anon', 'platform_private.secrets', 'SELECT') THEN
    RAISE EXCEPTION 'anon unexpectedly has direct access to private sentinel data';
  END IF;

  IF has_schema_privilege('anon', 'extensions', 'USAGE')
     OR has_table_privilege('anon', 'extensions.platform_acl_probe_unexposed', 'SELECT') THEN
    RAISE EXCEPTION 'schema-specific public defaults leaked to non-public schema';
  END IF;

  SELECT reloptions INTO view_options
  FROM pg_class WHERE oid = 'public.platform_acl_probe_view_invoker'::regclass;

  IF NOT COALESCE(view_options @> ARRAY['security_invoker=true'], false) THEN
    RAISE EXCEPTION 'invoker view probe is not configured as security_invoker';
  END IF;
END;
$assertions$;

NOTIFY pgrst, 'reload schema';
