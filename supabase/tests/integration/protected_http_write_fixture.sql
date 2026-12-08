-- C2c2 (#181): disposable authenticated RPC boundary, not a migration.
-- Load after the four existing private validator files in their transaction.
-- Existing C1 ownerless read probes remain unchanged; authenticated probes
-- must never be readable by the legacy code-only policy.
ALTER TABLE public.protected_dataset ADD COLUMN owner_subject text;
ALTER POLICY protected_dataset_select_by_code ON public.protected_dataset
  USING (owner_subject IS NULL AND code = COALESCE(
    (SELECT current_setting('request.headers',true)::jsonb ->> 'x-protected-code'),''));

CREATE ROLE brewmate_protected_rpc_executor NOLOGIN NOINHERIT NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE;
GRANT USAGE ON SCHEMA public, protected_contract_test TO brewmate_protected_rpc_executor;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA protected_contract_test TO brewmate_protected_rpc_executor;
GRANT SELECT ON public.protected_dataset TO brewmate_protected_rpc_executor;
GRANT UPDATE(data,generation) ON public.protected_dataset TO brewmate_protected_rpc_executor;

CREATE POLICY protected_rpc_owner_read ON public.protected_dataset
  FOR SELECT TO brewmate_protected_rpc_executor
  USING (owner_subject = (SELECT nullif(current_setting('request.jwt.claims',true),'')::jsonb ->> 'sub')
         AND (SELECT nullif(current_setting('request.jwt.claims',true),'')::jsonb ->> 'role') = 'authenticated');
CREATE POLICY protected_rpc_owner_update ON public.protected_dataset
  FOR UPDATE TO brewmate_protected_rpc_executor
  USING (owner_subject = (SELECT nullif(current_setting('request.jwt.claims',true),'')::jsonb ->> 'sub')
         AND (SELECT nullif(current_setting('request.jwt.claims',true),'')::jsonb ->> 'role') = 'authenticated')
  WITH CHECK (owner_subject = (SELECT nullif(current_setting('request.jwt.claims',true),'')::jsonb ->> 'sub')
         AND (SELECT nullif(current_setting('request.jwt.claims',true),'')::jsonb ->> 'role') = 'authenticated');

INSERT INTO public.protected_dataset(code,generation,data,owner_subject)
VALUES
 ('QA-C2C2-A',1,'{"recipes":[],"sessions":[],"beans":[],"logs":[],"grindChecks":[],"dialInProfiles":[],"deleted":{"old-recipe":50}}','11111111-1111-4111-8111-111111111111'),
 ('QA-C2C2-B',1,'{"recipes":[],"sessions":[],"beans":[],"logs":[],"grindChecks":[],"dialInProfiles":[],"deleted":{}}','22222222-2222-4222-8222-222222222222');

-- Only this RPC is exposed. The dedicated executor remains subject to RLS
-- and cannot change code/owner_subject, create rows or bypass the CAS helper.
-- Signed claims are trusted only in the disposable PostgREST request context;
-- the model does not establish a production Auth/session lifecycle.
CREATE FUNCTION public.protected_write_probe(
 p_code text, p_contract_version integer, p_expected_generation integer,
 p_expected_updated_at timestamptz, p_data jsonb
) RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog
AS $function$
DECLARE
 claims jsonb;
BEGIN
 IF session_user <> 'authenticator'
    OR current_setting('role',true) IS DISTINCT FROM 'authenticated'
    OR current_setting('request.method',true) IS DISTINCT FROM 'POST' THEN
   RETURN 'not_found';
 END IF;
 claims := nullif(current_setting('request.jwt.claims',true),'')::jsonb;
 IF (claims ->> 'role') IS DISTINCT FROM 'authenticated'
    OR jsonb_typeof(claims -> 'sub') IS DISTINCT FROM 'string'
    OR btrim(claims ->> 'sub') = '' THEN
   RETURN 'not_found';
 END IF;
 -- Do not reveal contract/validation errors or tokens for inaccessible rows.
 -- The helper acquires its own row lock and checks current RLS/CAS state.
 IF NOT EXISTS (SELECT 1 FROM public.protected_dataset AS d
                WHERE d.code=p_code AND d.owner_subject=claims ->> 'sub') THEN
   RETURN 'not_found';
 END IF;
 RETURN protected_contract_test.guarded_protected_write(
   p_code,p_contract_version,p_expected_generation,p_expected_updated_at,p_data);
END;
$function$;
ALTER FUNCTION public.protected_write_probe(text,integer,integer,timestamptz,jsonb)
 OWNER TO brewmate_protected_rpc_executor;
REVOKE ALL ON FUNCTION public.protected_write_probe(text,integer,integer,timestamptz,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.protected_write_probe(text,integer,integer,timestamptz,jsonb) TO authenticated;

DO $audit$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','authenticator'] LOOP
    IF pg_has_role(r,'brewmate_protected_rpc_executor','MEMBER')
       OR has_schema_privilege(r,'protected_contract_test','USAGE')
       OR has_function_privilege(r,'protected_contract_test.guarded_protected_write(text,integer,integer,timestamptz,jsonb)','EXECUTE')
       OR has_any_column_privilege(r,'public.protected_dataset','UPDATE')
       OR has_any_column_privilege(r,'public.protected_dataset','INSERT')
       OR has_table_privilege(r,'public.protected_dataset','DELETE,TRUNCATE') THEN
      RAISE EXCEPTION 'C2c2 alternate role access: %',r;
    END IF;
  END LOOP;
  IF has_any_column_privilege('brewmate_protected_rpc_executor','public.protected_dataset','INSERT')
     OR has_table_privilege('brewmate_protected_rpc_executor','public.protected_dataset','DELETE,TRUNCATE')
     OR has_column_privilege('brewmate_protected_rpc_executor','public.protected_dataset','owner_subject','UPDATE')
     OR has_column_privilege('brewmate_protected_rpc_executor','public.protected_dataset','code','UPDATE')
     OR has_column_privilege('brewmate_protected_rpc_executor','public.protected_dataset','updated_at','UPDATE')
     OR EXISTS(SELECT 1 FROM pg_roles WHERE rolname='brewmate_protected_rpc_executor'
         AND (rolcanlogin OR rolbypassrls OR rolsuper OR rolcreaterole OR rolcreatedb))
     OR EXISTS(SELECT 1 FROM pg_class WHERE oid='public.protected_dataset'::regclass
         AND relowner='brewmate_protected_rpc_executor'::regrole) THEN
    RAISE EXCEPTION 'C2c2 executor not least privilege';
  END IF;
  RAISE NOTICE 'PASS C2c2 RPC executor role and private helper ACL';
END;
$audit$;

-- C2c3 receipt experiment: private, append-only metadata, no duplicate payload.
CREATE TABLE protected_contract_test.operation_receipts (
 code text NOT NULL,
 owner_subject text NOT NULL,
 operation_id uuid NOT NULL,
 contract_version integer NOT NULL CHECK(contract_version=1),
 expected_generation integer NOT NULL,
 expected_updated_at timestamptz NOT NULL,
 payload_digest bytea NOT NULL CHECK(octet_length(payload_digest)=32),
 committed_generation integer NOT NULL,
 committed_updated_at timestamptz NOT NULL,
 PRIMARY KEY(code,owner_subject,operation_id)
);
REVOKE ALL ON protected_contract_test.operation_receipts FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON protected_contract_test.operation_receipts TO brewmate_protected_rpc_executor;
ALTER TABLE protected_contract_test.operation_receipts ENABLE ROW LEVEL SECURITY;
CREATE POLICY receipt_owner_select ON protected_contract_test.operation_receipts
 FOR SELECT TO brewmate_protected_rpc_executor
 USING (owner_subject=(SELECT nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')
    AND (SELECT nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'role')='authenticated');
CREATE POLICY receipt_owner_insert ON protected_contract_test.operation_receipts
 FOR INSERT TO brewmate_protected_rpc_executor
 WITH CHECK (owner_subject=(SELECT nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')
    AND (SELECT nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'role')='authenticated');

-- RED stubs: actual transport and grants, no read or receipt semantics yet.
CREATE FUNCTION public.protected_read_probe(p_code text,p_contract_version integer)
 RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog
 AS $f$ SELECT '{"status":"not_found"}'::jsonb; $f$;
CREATE FUNCTION public.protected_write_receipt_probe(p_code text,p_contract_version integer,
 p_expected_generation integer,p_expected_updated_at timestamptz,p_operation_id uuid,p_data jsonb)
 RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog
 AS $f$ SELECT '{"status":"not_found"}'::jsonb; $f$;
ALTER FUNCTION public.protected_read_probe(text,integer) OWNER TO brewmate_protected_rpc_executor;
ALTER FUNCTION public.protected_write_receipt_probe(text,integer,integer,timestamptz,uuid,jsonb) OWNER TO brewmate_protected_rpc_executor;
REVOKE ALL ON FUNCTION public.protected_read_probe(text,integer),
 public.protected_write_receipt_probe(text,integer,integer,timestamptz,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.protected_read_probe(text,integer),
 public.protected_write_receipt_probe(text,integer,integer,timestamptz,uuid,jsonb) TO authenticated;

COMMIT;
