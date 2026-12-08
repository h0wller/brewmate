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
 digest_version integer NOT NULL DEFAULT 1 CHECK(digest_version IN (1,2)),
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

-- This helper checks the disposable PostgREST request context, not a
-- production Auth lifecycle. It is not exposed as an RPC.
CREATE FUNCTION protected_contract_test.request_subject()
 RETURNS text LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog
 AS $f$
DECLARE claims jsonb;
BEGIN
 IF session_user <> 'authenticator'
    OR current_setting('role',true) IS DISTINCT FROM 'authenticated'
    OR current_setting('request.method',true) IS DISTINCT FROM 'POST' THEN
   RETURN NULL;
 END IF;
 claims := nullif(current_setting('request.jwt.claims',true),'')::jsonb;
 IF (claims->>'role') IS DISTINCT FROM 'authenticated'
    OR jsonb_typeof(claims->'sub') IS DISTINCT FROM 'string'
    OR btrim(claims->>'sub')='' THEN
   RETURN NULL;
 END IF;
 RETURN claims->>'sub';
END;
$f$;
REVOKE ALL ON FUNCTION protected_contract_test.request_subject() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION protected_contract_test.request_subject() TO brewmate_protected_rpc_executor;

CREATE FUNCTION public.protected_read_probe(p_code text,p_contract_version integer)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog
 AS $f$
DECLARE
 subject text := protected_contract_test.request_subject();
 snapshot public.protected_dataset%ROWTYPE;
BEGIN
 IF subject IS NULL THEN RETURN '{"status":"not_found"}'::jsonb; END IF;
 SELECT d.* INTO snapshot FROM public.protected_dataset d
 WHERE d.code=p_code AND d.owner_subject=subject;
 IF NOT FOUND THEN RETURN '{"status":"not_found"}'::jsonb; END IF;
 IF p_contract_version IS DISTINCT FROM 1 THEN
   RETURN '{"status":"unsupported_contract"}'::jsonb;
 END IF;
 -- Payload and revision originate from the same MVCC row, not two reads.
 RETURN jsonb_build_object('status','ok','data',snapshot.data,
    'generation',snapshot.generation,'updated_at',snapshot.updated_at);
END;
$f$;

-- #221 C3b2b-2: one private transactional receipt core for both digest
-- versions. Only the dedicated executor may call it; no client-supplied
-- digest or digest-version argument is exposed.
CREATE FUNCTION protected_contract_test.commit_protected_receipt(p_code text,p_contract_version integer,
 p_expected_generation integer,p_expected_updated_at timestamptz,p_operation_id uuid,p_data jsonb,
 p_digest_version integer,p_raw_digest bytea)
 RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog
 AS $f$
DECLARE
 subject text := protected_contract_test.request_subject();
 locked_row public.protected_dataset%ROWTYPE;
 receipt protected_contract_test.operation_receipts%ROWTYPE;
 digest bytea;
 outcome text;
BEGIN
 IF subject IS NULL THEN RETURN '{"status":"not_found"}'::jsonb; END IF;
 -- Same lock as the guarded CAS path, before checking receipt existence.
 -- Identical concurrent retries serialize with all writes to this dataset.
 SELECT d.* INTO locked_row FROM public.protected_dataset d
 WHERE d.code=p_code AND d.owner_subject=subject FOR UPDATE;
 IF NOT FOUND THEN RETURN '{"status":"not_found"}'::jsonb; END IF;
 IF p_operation_id IS NULL THEN RETURN '{"status":"invalid_operation"}'::jsonb; END IF;
 IF p_contract_version IS DISTINCT FROM 1 THEN RETURN '{"status":"unsupported_contract"}'::jsonb; END IF;
 IF p_expected_generation IS NULL OR p_expected_generation<1
    OR p_expected_updated_at IS NULL OR NOT isfinite(p_expected_updated_at) THEN
   RETURN '{"status":"invalid_token"}'::jsonb;
 END IF;
 IF p_data IS NULL THEN RETURN '{"status":"invalid_snapshot"}'::jsonb; END IF;
 -- v1 retains the original JSONB-text digest. v2 is computed by the
 -- private trusted raw-byte wrapper; never relabel an existing receipt.
 IF p_digest_version IS DISTINCT FROM 1 AND p_digest_version IS DISTINCT FROM 2 THEN
   RETURN '{"status":"receipt_version_mismatch"}'::jsonb;
 END IF;
 digest := CASE WHEN p_digest_version=1 THEN sha256(convert_to(p_data::text,'UTF8'))
                ELSE p_raw_digest END;
 IF digest IS NULL OR octet_length(digest)<>32 THEN
   RETURN '{"status":"invalid_snapshot"}'::jsonb;
 END IF;
 SELECT r.* INTO receipt FROM protected_contract_test.operation_receipts r
 WHERE r.code=p_code AND r.owner_subject=subject AND r.operation_id=p_operation_id;
 IF FOUND THEN
   IF receipt.digest_version IS DISTINCT FROM p_digest_version THEN
     RETURN '{"status":"receipt_version_mismatch"}'::jsonb;
   END IF;
   IF receipt.contract_version IS DISTINCT FROM p_contract_version
      OR receipt.expected_generation IS DISTINCT FROM p_expected_generation
      OR receipt.expected_updated_at IS DISTINCT FROM p_expected_updated_at
      OR receipt.payload_digest IS DISTINCT FROM digest THEN
     RETURN '{"status":"operation_mismatch"}'::jsonb;
   END IF;
   -- This is historical acknowledgement, not the current server token.
   RETURN jsonb_build_object('status','committed',
      'committed_generation',receipt.committed_generation,
      'committed_updated_at',receipt.committed_updated_at);
 END IF;

 outcome := protected_contract_test.guarded_protected_write(
   p_code,p_contract_version,p_expected_generation,p_expected_updated_at,p_data);
 IF outcome IS DISTINCT FROM 'ok' THEN RETURN jsonb_build_object('status',outcome); END IF;
 SELECT d.* INTO STRICT locked_row FROM public.protected_dataset d
 WHERE d.code=p_code AND d.owner_subject=subject;
 -- No exception swallowing. Receipt insert failure must abort the UPDATE
 -- as well. No receipt is created for rejected writes.
 INSERT INTO protected_contract_test.operation_receipts(
   code,owner_subject,operation_id,contract_version,expected_generation,
   expected_updated_at,digest_version,payload_digest,committed_generation,committed_updated_at)
 VALUES(p_code,subject,p_operation_id,p_contract_version,p_expected_generation,
   p_expected_updated_at,p_digest_version,digest,locked_row.generation,locked_row.updated_at);
 RETURN jsonb_build_object('status','committed','committed_generation',locked_row.generation,
   'committed_updated_at',locked_row.updated_at);
END;
$f$;

REVOKE ALL ON FUNCTION protected_contract_test.commit_protected_receipt(text,integer,integer,timestamptz,uuid,jsonb,integer,bytea)
 FROM PUBLIC,anon,authenticated,service_role,authenticator;
GRANT EXECUTE ON FUNCTION protected_contract_test.commit_protected_receipt(text,integer,integer,timestamptz,uuid,jsonb,integer,bytea)
 TO brewmate_protected_rpc_executor;

-- Historical interface, unchanged during the earlier disposable tests.
CREATE FUNCTION public.protected_write_receipt_probe(p_code text,p_contract_version integer,
 p_expected_generation integer,p_expected_updated_at timestamptz,p_operation_id uuid,p_data jsonb)
 RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog
 AS $legacy$
 SELECT protected_contract_test.commit_protected_receipt(
   p_code,p_contract_version,p_expected_generation,p_expected_updated_at,p_operation_id,p_data,1,NULL::bytea);
 $legacy$;

-- New digest version in the final disposable phase only. The gateway must
-- already have applied the shared JS raw and clock checks. SQL receives the
-- exact original octet-stream, checks its own JSON compatibility and computes
-- its own digest. No separate supplied hash can diverge from the data written.
CREATE FUNCTION public.protected_write_raw_receipt_probe(bytea)
 RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog
 AS $raw_write$
DECLARE
 decoded text;
 payload jsonb;
 expected_generation integer;
 expected_updated_at timestamptz;
 operation_id uuid;
BEGIN
 IF current_setting('role',true) IS DISTINCT FROM 'brewmate_protected_gateway'
    OR protected_contract_test.request_subject() IS NULL THEN
   RETURN '{"status":"not_found"}'::jsonb;
 END IF;
 IF $1 IS NULL THEN RETURN '{"status":"invalid_json"}'::jsonb; END IF;
 IF octet_length($1)>1048576 THEN RETURN '{"status":"raw_json_limit"}'::jsonb; END IF;
 BEGIN
   decoded := convert_from($1,'UTF8');
 EXCEPTION WHEN data_exception THEN
   RETURN '{"status":"invalid_encoding"}'::jsonb;
 END;
 BEGIN
   IF NOT (decoded IS JSON OBJECT) THEN RETURN '{"status":"invalid_json"}'::jsonb; END IF;
   IF NOT (decoded IS JSON OBJECT WITH UNIQUE KEYS) THEN RETURN '{"status":"ambiguous_json"}'::jsonb; END IF;
   payload := decoded::jsonb;
 EXCEPTION WHEN data_exception THEN
   RETURN '{"status":"unsupported_jsonb"}'::jsonb;
 WHEN program_limit_exceeded THEN
   RETURN '{"status":"raw_json_limit"}'::jsonb;
 END;
 IF NOT (payload ?& ARRAY['p_code','p_contract_version','p_expected_generation','p_expected_updated_at','p_operation_id','p_data'])
    OR (SELECT count(*) FROM jsonb_object_keys(payload))<>6
    OR jsonb_typeof(payload->'p_code') IS DISTINCT FROM 'string'
    OR jsonb_typeof(payload->'p_data') IS DISTINCT FROM 'object' THEN
   RETURN '{"status":"invalid_snapshot"}'::jsonb;
 END IF;
 IF (payload->'p_contract_version') IS DISTINCT FROM '1'::jsonb THEN
   RETURN '{"status":"unsupported_contract"}'::jsonb;
 END IF;
 IF jsonb_typeof(payload->'p_expected_generation') IS DISTINCT FROM 'number'
    OR jsonb_typeof(payload->'p_expected_updated_at') IS DISTINCT FROM 'string'
    OR jsonb_typeof(payload->'p_operation_id') IS DISTINCT FROM 'string' THEN
   RETURN '{"status":"invalid_token"}'::jsonb;
 END IF;
 BEGIN
   IF (payload->>'p_expected_generation')::numeric NOT BETWEEN 1 AND 2147483647
      OR trunc((payload->>'p_expected_generation')::numeric)<>(payload->>'p_expected_generation')::numeric THEN
     RETURN '{"status":"invalid_token"}'::jsonb;
   END IF;
   expected_generation := (payload->>'p_expected_generation')::numeric::integer;
   expected_updated_at := (payload->>'p_expected_updated_at')::timestamptz;
   operation_id := (payload->>'p_operation_id')::uuid;
 EXCEPTION WHEN data_exception THEN
   RETURN '{"status":"invalid_token"}'::jsonb;
 END;
 -- IMPORTANT: no exception handler encloses this write. A receipt INSERT
 -- failure aborts the same transaction as the guarded UPDATE.
 RETURN protected_contract_test.commit_protected_receipt(
   payload->>'p_code',1,expected_generation,expected_updated_at,operation_id,
   payload->'p_data',2,sha256($1));
END;
$raw_write$;
ALTER FUNCTION public.protected_write_raw_receipt_probe(bytea) OWNER TO brewmate_protected_rpc_executor;
REVOKE ALL ON FUNCTION public.protected_write_raw_receipt_probe(bytea)
 FROM PUBLIC,anon,authenticated,service_role,authenticator;

ALTER FUNCTION public.protected_read_probe(text,integer) OWNER TO brewmate_protected_rpc_executor;
ALTER FUNCTION public.protected_write_receipt_probe(text,integer,integer,timestamptz,uuid,jsonb) OWNER TO brewmate_protected_rpc_executor;
REVOKE ALL ON FUNCTION public.protected_read_probe(text,integer),
 public.protected_write_receipt_probe(text,integer,integer,timestamptz,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.protected_read_probe(text,integer),
 public.protected_write_receipt_probe(text,integer,integer,timestamptz,uuid,jsonb) TO authenticated;

DO $receipt_audit$
DECLARE r text;
BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','authenticator'] LOOP
   IF has_table_privilege(r,'protected_contract_test.operation_receipts','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
      OR has_function_privilege(r,'protected_contract_test.request_subject()','EXECUTE')
      OR has_function_privilege(r,'protected_contract_test.commit_protected_receipt(text,integer,integer,timestamptz,uuid,jsonb,integer,bytea)','EXECUTE')
      OR has_function_privilege(r,'public.protected_write_raw_receipt_probe(bytea)','EXECUTE') THEN
     RAISE EXCEPTION 'C2c3 receipt/helper exposed to %',r;
   END IF;
 END LOOP;
 IF has_table_privilege('brewmate_protected_rpc_executor','protected_contract_test.operation_receipts','UPDATE,DELETE,TRUNCATE')
    OR NOT has_table_privilege('brewmate_protected_rpc_executor','protected_contract_test.operation_receipts','SELECT')
    OR NOT has_table_privilege('brewmate_protected_rpc_executor','protected_contract_test.operation_receipts','INSERT') THEN
   RAISE EXCEPTION 'C2c3 invalid append-only receipt privileges';
 END IF;
 RAISE NOTICE 'PASS C2c3 private append-only receipt ACL';
END;
$receipt_audit$;

-- #221 C1: disposable, read-only raw request transport probe.
-- No data/receipt access, no elevated role, no request body in response.
-- Validate syntax and unique decoded member names before jsonb can erase
-- repeated keys. This is diagnostic only; numeric fidelity is a separate slice.
CREATE FUNCTION public.protected_raw_probe(bytea)
 RETURNS text LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog
 AS $raw$
DECLARE
 claims jsonb;
 decoded text;
BEGIN
 IF session_user <> 'authenticator'
    OR current_setting('role',true) IS DISTINCT FROM 'authenticated'
    OR current_setting('request.method',true) IS DISTINCT FROM 'POST' THEN
   RETURN 'not_authorized';
 END IF;
 claims := nullif(current_setting('request.jwt.claims',true),'')::jsonb;
 IF (claims->>'role') IS DISTINCT FROM 'authenticated'
    OR jsonb_typeof(claims->'sub') IS DISTINCT FROM 'string'
    OR btrim(claims->>'sub')='' THEN
   RETURN 'not_authorized';
 END IF;
 IF $1 IS NULL THEN RETURN 'invalid_json'; END IF;
 IF octet_length($1) > 1048576 THEN RETURN 'raw_json_limit'; END IF;
 BEGIN
   decoded := convert_from($1,'UTF8');
 EXCEPTION WHEN data_exception THEN
   RETURN 'invalid_encoding';
 END;
 BEGIN
   IF NOT (decoded IS JSON OBJECT) THEN RETURN 'invalid_json'; END IF;
   IF NOT (decoded IS JSON OBJECT WITH UNIQUE KEYS) THEN RETURN 'ambiguous_json'; END IF;
   PERFORM decoded::jsonb;
 EXCEPTION WHEN data_exception THEN
   RETURN 'unsupported_jsonb';
 WHEN program_limit_exceeded THEN
   RETURN 'raw_json_limit';
 END;
 RETURN 'ok';
END;
$raw$;
REVOKE ALL ON FUNCTION public.protected_raw_probe(bytea) FROM PUBLIC,anon,authenticated,service_role,authenticator;
GRANT EXECUTE ON FUNCTION public.protected_raw_probe(bytea) TO authenticated;
DO $raw_acl$
BEGIN
 IF has_function_privilege('anon','public.protected_raw_probe(bytea)','EXECUTE')
    OR has_function_privilege('service_role','public.protected_raw_probe(bytea)','EXECUTE')
    OR has_function_privilege('authenticator','public.protected_raw_probe(bytea)','EXECUTE')
    OR NOT has_function_privilege('authenticated','public.protected_raw_probe(bytea)','EXECUTE')
    OR EXISTS (SELECT 1 FROM pg_proc WHERE oid='public.protected_raw_probe(bytea)'::regprocedure AND prosecdef) THEN
   RAISE EXCEPTION 'C1 raw probe ACL invalid';
 END IF;
 RAISE NOTICE 'PASS #221 C1 raw probe security invoker and explicit ACL';
END;
$raw_acl$;

COMMIT;
