-- C2c1 (#179) RED scaffold. Private disposable test schema only.
CREATE FUNCTION protected_contract_test.guarded_protected_write(
  p_code text, p_contract_version integer, p_expected_generation integer,
  p_expected_updated_at timestamptz, p_data jsonb
) RETURNS text LANGUAGE sql SECURITY INVOKER SET search_path = pg_catalog
AS $function$ SELECT 'ok'::text; $function$;
REVOKE ALL ON FUNCTION protected_contract_test.guarded_protected_write(text,integer,integer,timestamptz,jsonb)
 FROM PUBLIC, anon, authenticated, service_role;
