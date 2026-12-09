-- #146 scoped retirement probe. Disposable PostgreSQL only. NOT a migration.
-- Requires the exact legacy and protected fixtures loaded by scoped-check.sh.
-- Sequential A/B and rollback checks; not concurrent HTTP/browser acceptance.
\set ON_ERROR_STOP on
BEGIN;
DO $guard$
BEGIN
 IF current_database() <> 'brewmate_release_146_scoped' OR current_user <> 'postgres'
    OR current_setting('qa.release146_scoped',true) IS DISTINCT FROM 'yes'
    OR EXISTS (SELECT 1 FROM public.sync) THEN
   RAISE EXCEPTION 'Refusing non-disposable or already populated database';
 END IF;
END
$guard$;

-- Test-only permanent identity marker on the legacy row. Client write grants
-- remain unchanged, but no API caller may set/clear the marker.
ALTER TABLE public.sync ADD COLUMN qa146_retired boolean NOT NULL DEFAULT false;
CREATE FUNCTION public.qa146_legacy_fence()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
DECLARE
 trusted_owner boolean := current_user='postgres'
   AND coalesce(current_setting('request.method',true),'')=''
   AND coalesce(current_setting('request.path',true),'')=''
   AND coalesce(current_setting('request.headers',true),'')='';
BEGIN
 IF TG_OP='UPDATE' AND OLD.qa146_retired THEN
   RAISE EXCEPTION 'SYNC_CLIENT_UPGRADE_REQUIRED: protected dataset requires a compatible client'
     USING ERRCODE='P0001';
 END IF;
 IF NOT trusted_owner THEN
   IF (TG_OP='INSERT' AND NEW.qa146_retired)
      OR (TG_OP='UPDATE' AND NEW.qa146_retired IS DISTINCT FROM OLD.qa146_retired) THEN
     RAISE EXCEPTION 'SYNC_CLIENT_UPGRADE_REQUIRED: retirement marker is server-owned'
       USING ERRCODE='P0001';
   END IF;
 END IF;
 RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.qa146_legacy_fence() FROM PUBLIC,anon,authenticated,service_role;
-- Alphabetically before the existing CAS trigger. The row version still belongs to CAS.
CREATE TRIGGER aa_qa146_legacy_fence BEFORE INSERT OR UPDATE ON public.sync
 FOR EACH ROW EXECUTE FUNCTION public.qa146_legacy_fence();

-- Owner-only test surrogate, not an exposed activation RPC or Auth proof.
-- Acquire the same row lock as legacy UPDATE, compare the preflight revision,
-- validate existing structure, copy + retire in one transaction. No new code
-- can be reserved without an existing durable legacy identity in this probe.
CREATE FUNCTION protected_contract_test.qa146_activate(p_code text,p_expected timestamptz,p_owner text)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
DECLARE src public.sync%ROWTYPE; checked text;
BEGIN
 IF current_user <> 'postgres' OR coalesce(p_owner,'')='' THEN
   RAISE EXCEPTION 'QA146_OWNER_ONLY';
 END IF;
 SELECT * INTO src FROM public.sync WHERE id=p_code FOR UPDATE;
 IF NOT FOUND OR src.qa146_retired OR src.updated_at IS DISTINCT FROM p_expected THEN
   RAISE EXCEPTION 'QA146_STALE_ACTIVATION';
 END IF;
 checked := protected_contract_test.validate_retirement_transition(src.data,src.data);
 IF checked IS DISTINCT FROM 'ok' THEN
   RAISE EXCEPTION 'QA146_INVALID_SNAPSHOT: %',checked;
 END IF;
 INSERT INTO public.protected_dataset(code,generation,data,owner_subject)
 VALUES (src.id,1,src.data,p_owner);
 UPDATE public.sync SET qa146_retired=true WHERE id=src.id;
 IF NOT FOUND THEN RAISE EXCEPTION 'QA146_MISSING_LEGACY_ROW'; END IF;
END
$fn$;
REVOKE ALL ON FUNCTION protected_contract_test.qa146_activate(text,timestamptz,text)
 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION protected_contract_test.qa146_snapshot()
RETURNS jsonb LANGUAGE sql SET search_path=pg_catalog AS $fn$
 SELECT jsonb_build_object(
   'legacy',(SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY id),'[]') FROM public.sync s),
   'protected',(SELECT coalesce(jsonb_agg(to_jsonb(d) ORDER BY code),'[]') FROM public.protected_dataset d),
   'receipts',(SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY code,owner_subject,operation_id),'[]') FROM protected_contract_test.operation_receipts r))
$fn$;
REVOKE ALL ON FUNCTION protected_contract_test.qa146_snapshot() FROM PUBLIC,anon,authenticated,service_role;

-- Inject failure after protected INSERT, at the subsequent legacy retirement.
ALTER TABLE public.sync ADD CONSTRAINT qa146_fault
 CHECK (NOT (id='QA-146-F' AND qa146_retired));

DO $test$
DECLARE
 a constant text := 'QA-146-A';
 b constant text := 'QA-146-B';
 r constant text := 'QA-146-R';
 f constant text := 'QA-146-F';
 subject constant text := '11111111-1111-4111-8111-111111111111';
 empty_data jsonb := '{"recipes":[],"sessions":[],"beans":[],"logs":[],"grindChecks":[],"dialInProfiles":[],"deleted":{"old-recipe":50}}';
 cup_data jsonb;
 measured jsonb;
 deleted_data jsonb;
 a_version timestamptz; b_version timestamptz; r_version timestamptz; f_version timestamptz;
 before_state jsonb; after_state jsonb; n integer;
 attempt text; expected_state text; rejected boolean;
BEGIN
 cup_data := empty_data || '{"logs":[{"id":"cup-a","createdAt":100,"startedAt":200,"updatedAt":300}]}';
 measured := cup_data || '{"extractionRecords":[{"version":1,"id":"obs-a","logId":"cup-a","cupAnchor":{"createdAt":100,"startedAt":200},"measurement":{"version":999,"opaque":[null,2,"coffee"]},"future":{"v":1}}]}';
 deleted_data := empty_data || '{"deleted":{"old-recipe":50,"cup-a":400}}';
 INSERT INTO public.sync(id,data) VALUES (a,measured),(r,cup_data),(f,cup_data);
 SELECT updated_at INTO a_version FROM public.sync WHERE id=a;
 SELECT updated_at INTO r_version FROM public.sync WHERE id=r;
 SELECT updated_at INTO f_version FROM public.sync WHERE id=f;

 -- B is not protected: actual anon insert and CAS update before A activation.
 PERFORM set_config('request.method','POST',true);
 PERFORM set_config('request.path','/sync',true);
 PERFORM set_config('request.headers',jsonb_build_object('x-sync-code',b)::text,true);
 EXECUTE 'SET LOCAL ROLE anon';
 INSERT INTO public.sync(id,data) VALUES (b,cup_data) RETURNING updated_at INTO b_version;
 EXECUTE 'RESET ROLE';
 IF b_version IS NULL THEN RAISE EXCEPTION 'B insert did not return a version'; END IF;
 PERFORM set_config('request.method','PATCH',true);
 PERFORM set_config('request.headers',jsonb_build_object('x-sync-code',b,'x-sync-expected-updated-at',b_version)::text,true);
 EXECUTE 'SET LOCAL ROLE anon';
 UPDATE public.sync SET data=deleted_data WHERE id=b AND updated_at=b_version RETURNING updated_at INTO b_version;
 GET DIAGNOSTICS n=ROW_COUNT;
 EXECUTE 'RESET ROLE';
 IF n<>1 OR (SELECT data FROM public.sync WHERE id=b) IS DISTINCT FROM deleted_data THEN
   RAISE EXCEPTION 'B did not remain writable before activation';
 END IF;
 RAISE NOTICE 'PASS B legacy insert and CAS update before activation';

 -- Old-first ordering, NOT a concurrency test. No protected-only observation
 -- is published before activation; stale activation must abort, not import.
 PERFORM set_config('request.headers',jsonb_build_object('x-sync-code',r,'x-sync-expected-updated-at',r_version)::text,true);
 EXECUTE 'SET LOCAL ROLE anon';
 UPDATE public.sync SET data=deleted_data WHERE id=r AND updated_at=r_version;
 GET DIAGNOSTICS n=ROW_COUNT;
 EXECUTE 'RESET ROLE';
 IF n<>1 OR (SELECT data FROM public.sync WHERE id=r) IS DISTINCT FROM deleted_data THEN
   RAISE EXCEPTION 'old-first positive control failed';
 END IF;
 PERFORM set_config('request.method','',true);
 PERFORM set_config('request.path','',true);
 PERFORM set_config('request.headers','',true);
 before_state := protected_contract_test.qa146_snapshot();
 rejected := false;
 BEGIN
   PERFORM protected_contract_test.qa146_activate(r,r_version,subject);
 EXCEPTION WHEN raise_exception THEN
   IF SQLERRM <> 'QA146_STALE_ACTIVATION' THEN RAISE; END IF;
   rejected := true;
 END;
 IF NOT rejected OR protected_contract_test.qa146_snapshot() IS DISTINCT FROM before_state THEN
   RAISE EXCEPTION 'stale activation did not abort cleanly';
 END IF;
 RAISE NOTICE 'PASS old-first ordering: stale activation rejected without additional changes';

 -- Fault occurs after INSERT but before retirement. Compare all rows/receipts.
 rejected := false;
 BEGIN
   PERFORM protected_contract_test.qa146_activate(f,f_version,subject);
 EXCEPTION WHEN check_violation THEN
   GET STACKED DIAGNOSTICS expected_state=CONSTRAINT_NAME;
   IF expected_state <> 'qa146_fault' THEN RAISE; END IF;
   rejected := true;
 END;
 IF NOT rejected OR protected_contract_test.qa146_snapshot() IS DISTINCT FROM before_state THEN
   RAISE EXCEPTION 'failed activation left partial state';
 END IF;
 RAISE NOTICE 'PASS failed activation rolls back copy and retirement';

 -- Activation-first ordering. Copy a real nonempty contract fixture with
 -- opaque observation, verified parent anchor and a nonempty tombstone.
 PERFORM protected_contract_test.qa146_activate(a,a_version,subject);
 IF NOT (SELECT qa146_retired FROM public.sync WHERE id=a)
    OR NOT EXISTS (SELECT 1 FROM public.protected_dataset WHERE code=a AND owner_subject=subject AND generation=1 AND data=measured)
    OR (SELECT data FROM public.sync WHERE id=a) IS DISTINCT FROM measured
    OR (SELECT updated_at FROM public.sync WHERE id=a) IS DISTINCT FROM a_version THEN
   RAISE EXCEPTION 'activation did not preserve the exact synthetic snapshot';
 END IF;
 after_state := protected_contract_test.qa146_snapshot();
 IF (after_state->'receipts') IS DISTINCT FROM (before_state->'receipts')
    OR (SELECT jsonb_agg(x ORDER BY x->>'id') FROM jsonb_array_elements(after_state->'legacy') x WHERE x->>'id'<>a)
       IS DISTINCT FROM (SELECT jsonb_agg(x ORDER BY x->>'id') FROM jsonb_array_elements(before_state->'legacy') x WHERE x->>'id'<>a)
    OR (SELECT jsonb_agg(x ORDER BY x->>'code') FROM jsonb_array_elements(after_state->'protected') x WHERE x->>'code'<>a)
       IS DISTINCT FROM (SELECT jsonb_agg(x ORDER BY x->>'code') FROM jsonb_array_elements(before_state->'protected') x WHERE x->>'code'<>a) THEN
   RAISE EXCEPTION 'activation altered unrelated data';
 END IF;
 before_state := after_state;
 RAISE NOTICE 'PASS A activation copies measurement and tombstone and leaves unrelated rows unchanged';

 -- The API roles cannot delete/truncate the durable legacy identity.
 IF has_table_privilege('anon','public.sync','DELETE,TRUNCATE')
    OR has_table_privilege('authenticated','public.sync','DELETE,TRUNCATE')
    OR has_table_privilege('service_role','public.sync','DELETE,TRUNCATE') THEN
   RAISE EXCEPTION 'durable identity cannot be guaranteed by API ACL';
 END IF;

 FOREACH attempt IN ARRAY ARRAY['patch','insert','upsert','clear-marker'] LOOP
   PERFORM set_config('request.method',CASE WHEN attempt IN ('insert','upsert') THEN 'POST' ELSE 'PATCH' END,true);
   PERFORM set_config('request.path','/sync',true);
   PERFORM set_config('request.headers',jsonb_build_object('x-sync-code',a,'x-sync-expected-updated-at',a_version)::text,true);
   rejected := false;
   EXECUTE 'SET LOCAL ROLE anon';
   BEGIN
     CASE attempt
       WHEN 'patch' THEN UPDATE public.sync SET data=deleted_data WHERE id=a AND updated_at=a_version;
       WHEN 'insert' THEN INSERT INTO public.sync(id,data) VALUES (a,deleted_data);
       WHEN 'upsert' THEN INSERT INTO public.sync(id,data) VALUES (a,deleted_data)
                          ON CONFLICT (id) DO UPDATE SET data=excluded.data;
       WHEN 'clear-marker' THEN UPDATE public.sync SET qa146_retired=false WHERE id=a;
     END CASE;
   EXCEPTION WHEN unique_violation THEN
     IF attempt <> 'insert' THEN RAISE; END IF;
     rejected := true;
   WHEN raise_exception THEN
     IF attempt='insert' OR SQLERRM NOT LIKE 'SYNC_CLIENT_UPGRADE_REQUIRED:%' THEN RAISE; END IF;
     rejected := true;
   END;
   EXECUTE 'RESET ROLE';
   IF NOT rejected OR protected_contract_test.qa146_snapshot() IS DISTINCT FROM before_state THEN
     RAISE EXCEPTION 'legacy operation % failed to preserve A',attempt;
   END IF;
   RAISE NOTICE 'PASS A legacy % rejected, all snapshots unchanged',attempt;
 END LOOP;

 -- A client must not mark B as retired to lock out the legacy dataset.
 PERFORM set_config('request.method','PATCH',true);
 PERFORM set_config('request.headers',jsonb_build_object('x-sync-code',b,'x-sync-expected-updated-at',b_version)::text,true);
 rejected := false;
 EXECUTE 'SET LOCAL ROLE anon';
 BEGIN
   UPDATE public.sync SET qa146_retired=true WHERE id=b AND updated_at=b_version;
 EXCEPTION WHEN raise_exception THEN
   IF SQLERRM NOT LIKE 'SYNC_CLIENT_UPGRADE_REQUIRED:%' THEN RAISE; END IF;
   rejected := true;
 END;
 EXECUTE 'RESET ROLE';
 IF NOT rejected OR protected_contract_test.qa146_snapshot() IS DISTINCT FROM before_state THEN
   RAISE EXCEPTION 'client could alter the server-owned retirement marker';
 END IF;
 RAISE NOTICE 'PASS B client cannot set retirement marker';

 -- B continues writing after activation; exact A and receipts stay unchanged.
 PERFORM set_config('request.method','PATCH',true);
 PERFORM set_config('request.headers',jsonb_build_object('x-sync-code',b,'x-sync-expected-updated-at',b_version)::text,true);
 EXECUTE 'SET LOCAL ROLE anon';
 UPDATE public.sync SET data=deleted_data || '{"recipes":[{"id":"b-recipe","updatedAt":500}]}' WHERE id=b AND updated_at=b_version;
 GET DIAGNOSTICS n=ROW_COUNT;
 EXECUTE 'RESET ROLE';
 after_state := protected_contract_test.qa146_snapshot();
 IF n<>1 OR (SELECT data FROM public.sync WHERE id=b) IS DISTINCT FROM (deleted_data || '{"recipes":[{"id":"b-recipe","updatedAt":500}]}')
    OR (after_state->'protected') IS DISTINCT FROM (before_state->'protected')
    OR (after_state->'receipts') IS DISTINCT FROM (before_state->'receipts')
    OR (SELECT jsonb_agg(x ORDER BY x->>'id') FROM jsonb_array_elements(after_state->'legacy') x WHERE x->>'id'<>b)
       IS DISTINCT FROM (SELECT jsonb_agg(x ORDER BY x->>'id') FROM jsonb_array_elements(before_state->'legacy') x WHERE x->>'id'<>b) THEN
   RAISE EXCEPTION 'B post-activation write failed or changed unrelated state';
 END IF;
 RAISE NOTICE 'PASS B remains writable after A activation';
END
$test$;
ROLLBACK;
-- This is intentionally a test-only transactional probe. A true concurrent
-- PostgREST/browser race, product Auth/transport and raw-byte fidelity are NOT tested.
