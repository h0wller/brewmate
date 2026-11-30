DO $test$
DECLARE
  client_role text;
  privilege_name text;
BEGIN
  FOREACH client_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    FOREACH privilege_name IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE'] LOOP
      IF NOT has_table_privilege(client_role, 'public.sync', privilege_name) THEN
        RAISE EXCEPTION '% must retain % on public.sync', client_role, privilege_name;
      END IF;
    END LOOP;

    FOREACH privilege_name IN ARRAY ARRAY['DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN'] LOOP
      IF has_table_privilege(client_role, 'public.sync', privilege_name) THEN
        RAISE EXCEPTION '% must not have % on public.sync', client_role, privilege_name;
      END IF;
    END LOOP;
  END LOOP;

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
