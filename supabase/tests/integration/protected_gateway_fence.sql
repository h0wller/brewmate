-- #221 C3a: late disposable privilege experiment, NOT a migration.
-- The preceding legacy HTTP and I2 tests have already finished.
-- Both previous direct write paths must be disabled before gateway use.
BEGIN;
CREATE ROLE brewmate_protected_gateway NOLOGIN NOINHERIT NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE;
GRANT brewmate_protected_gateway TO authenticator;
GRANT USAGE ON SCHEMA public TO brewmate_protected_gateway;

-- The CI issuer signs both kinds of synthetic assertions. No client can
-- choose the role by supplying a header or an unsigned claim.
-- This does not model a real production issuer or secret separation.
CREATE OR REPLACE FUNCTION protected_contract_test.request_subject()
 RETURNS text LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog
 AS $f$
DECLARE claims jsonb; request_role text;
BEGIN
 request_role := current_setting('role',true);
 IF session_user <> 'authenticator'
    OR request_role NOT IN ('authenticated','brewmate_protected_gateway')
    OR current_setting('request.method',true) IS DISTINCT FROM 'POST' THEN
   RETURN NULL;
 END IF;
 claims := nullif(current_setting('request.jwt.claims',true),'')::jsonb;
 IF (claims->>'role') IS DISTINCT FROM request_role
    OR jsonb_typeof(claims->'sub') IS DISTINCT FROM 'string'
    OR btrim(claims->>'sub')='' THEN
   RETURN NULL;
 END IF;
 RETURN claims->>'sub';
END;
$f$;

-- The dedicated existing RPC executor still uses the signed subject and
-- remains subject to RLS; the gateway role itself gets no table grants.
ALTER POLICY protected_rpc_owner_read ON public.protected_dataset
 USING (owner_subject=(SELECT nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')
    AND (SELECT nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'role') IN ('authenticated','brewmate_protected_gateway'));
ALTER POLICY protected_rpc_owner_update ON public.protected_dataset
 USING (owner_subject=(SELECT nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')
    AND (SELECT nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'role') IN ('authenticated','brewmate_protected_gateway'))
 WITH CHECK (owner_subject=(SELECT nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')
    AND (SELECT nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'role') IN ('authenticated','brewmate_protected_gateway'));
ALTER POLICY receipt_owner_select ON protected_contract_test.operation_receipts
 USING (owner_subject=(SELECT nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')
    AND (SELECT nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'role') IN ('authenticated','brewmate_protected_gateway'));
ALTER POLICY receipt_owner_insert ON protected_contract_test.operation_receipts
 WITH CHECK (owner_subject=(SELECT nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')
    AND (SELECT nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'role') IN ('authenticated','brewmate_protected_gateway'));

REVOKE EXECUTE ON FUNCTION public.protected_write_probe(text,integer,integer,timestamptz,jsonb),
 public.protected_write_receipt_probe(text,integer,integer,timestamptz,uuid,jsonb)
 FROM PUBLIC,anon,authenticated,service_role,authenticator;
GRANT EXECUTE ON FUNCTION public.protected_write_receipt_probe(text,integer,integer,timestamptz,uuid,jsonb)
 TO brewmate_protected_gateway;
COMMIT;
