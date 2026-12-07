-- C2b1 (#169) RED scaffold. Load after protected_shared_transition.sql
-- in the same disposable transaction; the test script rolls back both.
CREATE FUNCTION protected_contract_test.validate_extraction_transition(before_data jsonb, after_data jsonb)
RETURNS text
LANGUAGE sql IMMUTABLE SECURITY INVOKER
SET search_path = pg_catalog
AS $validator$
  SELECT 'ok'::text;
$validator$;
REVOKE ALL ON FUNCTION protected_contract_test.validate_extraction_transition(jsonb, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
