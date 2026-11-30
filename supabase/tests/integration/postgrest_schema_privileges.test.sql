DO $test$
BEGIN
  IF NOT has_schema_privilege('anon', 'public', 'USAGE') THEN
    RAISE EXCEPTION 'baseline migration must grant public schema USAGE to anon';
  END IF;
  IF NOT has_schema_privilege('authenticated', 'public', 'USAGE') THEN
    RAISE EXCEPTION 'baseline migration must grant public schema USAGE to authenticated';
  END IF;
  IF NOT has_schema_privilege('service_role', 'public', 'USAGE') THEN
    RAISE EXCEPTION 'baseline migration must grant public schema USAGE to service_role';
  END IF;
END;
$test$;
