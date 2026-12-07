-- C2a (#165) RED scaffold; disposable PostgreSQL only.
-- Load this and protected_shared_transition.test.sql in ONE psql session.
-- This schema and function are rolled back before PostgREST starts.
BEGIN;
CREATE SCHEMA protected_contract_test;
REVOKE ALL ON SCHEMA protected_contract_test FROM PUBLIC, anon, authenticated, service_role;
CREATE FUNCTION protected_contract_test.validate_shared_transition(before_data jsonb, after_data jsonb)
RETURNS text
LANGUAGE sql IMMUTABLE SECURITY INVOKER
SET search_path = pg_catalog
AS $validator$
  SELECT 'ok'::text;
$validator$;
REVOKE ALL ON FUNCTION protected_contract_test.validate_shared_transition(jsonb, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
