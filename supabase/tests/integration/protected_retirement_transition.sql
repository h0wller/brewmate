-- C2b2 (#171) RED scaffold; load in private disposable transaction.
CREATE FUNCTION protected_contract_test.validate_retirement_transition(before_data jsonb, after_data jsonb)
RETURNS text LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = pg_catalog
AS $validator$ SELECT 'ok'::text; $validator$;
REVOKE ALL ON FUNCTION protected_contract_test.validate_retirement_transition(jsonb,jsonb)
 FROM PUBLIC, anon, authenticated, service_role;
