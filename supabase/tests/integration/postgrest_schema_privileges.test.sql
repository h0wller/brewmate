DO $test$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_namespace n
    CROSS JOIN LATERAL aclexplode(n.nspacl) privilege
    WHERE n.nspname = 'public'
      AND privilege.grantee = 'anon'::regrole
      AND privilege.privilege_type = 'USAGE'
  ) THEN
    RAISE EXCEPTION 'baseline migration must explicitly grant public schema USAGE to anon';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_namespace n
    CROSS JOIN LATERAL aclexplode(n.nspacl) privilege
    WHERE n.nspname = 'public'
      AND privilege.grantee = 'authenticated'::regrole
      AND privilege.privilege_type = 'USAGE'
  ) THEN
    RAISE EXCEPTION 'baseline migration must explicitly grant public schema USAGE to authenticated';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_namespace n
    CROSS JOIN LATERAL aclexplode(n.nspacl) privilege
    WHERE n.nspname = 'public'
      AND privilege.grantee = 'service_role'::regrole
      AND privilege.privilege_type = 'USAGE'
  ) THEN
    RAISE EXCEPTION 'baseline migration must explicitly grant public schema USAGE to service_role';
  END IF;
END;
$test$;
