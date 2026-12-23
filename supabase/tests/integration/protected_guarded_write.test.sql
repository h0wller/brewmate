-- C2c1: execute actual writes to an isolated synthetic row, roll everything
-- back before HTTP. No production table/schema or client grant changes.
DO $test$
DECLARE
  target_code constant text := 'QA-C2C1-GUARDED-WRITE';
  unknown_code constant text := 'QA-C2C1-UNKNOWN';
  empty_data jsonb := '{"recipes":[],"sessions":[],"beans":[],"logs":[],"grindChecks":[],"dialInProfiles":[],"deleted":{"old-recipe":50}}';
  cup jsonb := '{"id":"cup-a","createdAt":100,"startedAt":200,"updatedAt":300}';
  observation jsonb := '{"version":1,"id":"obs-a","logId":"cup-a","cupAnchor":{"createdAt":100,"startedAt":200},"measurement":{"version":999,"opaque":[1,2]}}';
  witness jsonb := '{"logId":"cup-a","cupAnchor":{"createdAt":100,"startedAt":200},"deletedAt":400}';
  live_data jsonb;
  edited_data jsonb;
  retired_data jsonb;
  original public.protected_dataset%ROWTYPE;
  current_row public.protected_dataset%ROWTYPE;
  other_rows jsonb;
  role_name text;
  example record;
  result text;
  failures integer := 0;
  checked integer := 0;
BEGIN
  live_data := empty_data || jsonb_build_object('logs',jsonb_build_array(cup),'extractionRecords',jsonb_build_array(observation));
  edited_data := live_data || jsonb_build_object('logs',jsonb_build_array(cup || '{"updatedAt":350,"note":"edited"}'));
  retired_data := empty_data || jsonb_build_object('deleted','{"old-recipe":50,"cup-a":400}'::jsonb,
    'extractionRecords','[]'::jsonb,'retiredExtractionIds',jsonb_build_object('obs-a',witness));
  SELECT jsonb_agg(to_jsonb(d) ORDER BY d.code) INTO other_rows FROM public.protected_dataset d;
  INSERT INTO public.protected_dataset(code,generation,data) VALUES(target_code,1,live_data);
  SELECT * INTO STRICT original FROM public.protected_dataset WHERE code=target_code;

  FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF has_schema_privilege(role_name,'protected_contract_test','USAGE')
       OR has_function_privilege(role_name,'protected_contract_test.guarded_protected_write(text,integer,integer,timestamptz,jsonb)','EXECUTE')
       OR has_table_privilege(role_name,'public.protected_dataset','UPDATE')
       OR has_table_privilege(role_name,'public.protected_dataset','INSERT')
       OR has_table_privilege(role_name,'public.protected_dataset','DELETE') THEN
      RAISE EXCEPTION 'C2c1 API role write access exposed';
    END IF;
  END LOOP;

  -- Each denial must preserve the complete row, not only the payload.
  FOR example IN SELECT * FROM (VALUES
    ('null contract',target_code,NULL::integer,1,original.updated_at,edited_data,'unsupported_contract'),
    ('legacy contract',target_code,0,1,original.updated_at,edited_data,'unsupported_contract'),
    ('future contract',target_code,2,1,original.updated_at,edited_data,'unsupported_contract'),
    ('null dataset code',NULL::text,1,1,original.updated_at,edited_data,'invalid_token'),
    ('empty dataset code','',1,1,original.updated_at,edited_data,'invalid_token'),
    ('long dataset code',repeat('x',129),1,1,original.updated_at,edited_data,'invalid_token'),
    ('null generation',target_code,1,NULL::integer,original.updated_at,edited_data,'invalid_token'),
    ('negative generation',target_code,1,-1,original.updated_at,edited_data,'invalid_token'),
    ('null timestamp',target_code,1,1,NULL::timestamptz,edited_data,'invalid_token'),
    ('infinite timestamp',target_code,1,1,'infinity'::timestamptz,edited_data,'invalid_token'),
    ('unknown dataset never inserts',unknown_code,1,1,original.updated_at,edited_data,'not_found'),
    ('stale generation',target_code,1,2,original.updated_at,edited_data,'conflict'),
    ('stale timestamp',target_code,1,1,original.updated_at-interval '1 microsecond',edited_data,'conflict'),
    ('null payload',target_code,1,1,original.updated_at,NULL::jsonb,'invalid_snapshot'),
    ('missing collection',target_code,1,1,original.updated_at,edited_data-'beans','invalid_collection'),
    ('retired shared ID with fresh CAS',target_code,1,1,original.updated_at,live_data||'{"recipes":[{"id":"old-recipe","updatedAt":999}]}','live_retired_id'),
    ('tombstone removed with fresh CAS',target_code,1,1,original.updated_at,live_data||'{"deleted":{}}','retired_marker_removed'),
    ('measurement mutated with fresh CAS',target_code,1,1,original.updated_at,live_data||jsonb_build_object('extractionRecords',jsonb_build_array(observation||'{"measurement":42}')),'immutable_extraction_changed'),
    ('measurement silently lost',target_code,1,1,original.updated_at,live_data||'{"extractionRecords":[]}','extraction_removed_without_parent_retirement')
  ) AS t(label,code,contract_version,generation,token,data,expected) LOOP
    result := protected_contract_test.guarded_protected_write(example.code,example.contract_version,example.generation,example.token,example.data);
    SELECT * INTO STRICT current_row FROM public.protected_dataset WHERE code=target_code;
    checked := checked+1;
    IF result IS DISTINCT FROM example.expected OR current_row IS DISTINCT FROM original
       OR EXISTS(SELECT 1 FROM public.protected_dataset WHERE code=unknown_code) THEN
      failures := failures+1;
      RAISE NOTICE 'FAIL C2c1 %: expected %, got % or row changed',example.label,example.expected,result;
    ELSE RAISE NOTICE 'PASS C2c1 %',example.label; END IF;
  END LOOP;

  -- Stop after the negative suite if the stub is still installed, so a failed
  -- positive write cannot turn the following token assertions into noise.
  IF failures<>0 THEN RAISE EXCEPTION 'C2c1 negative suite: % of % checks failed',failures,checked; END IF;

  result := protected_contract_test.guarded_protected_write(target_code,1,original.generation,original.updated_at,edited_data);
  SELECT * INTO STRICT current_row FROM public.protected_dataset WHERE code=target_code;
  IF result IS DISTINCT FROM 'ok' OR current_row.data IS DISTINCT FROM edited_data
     OR current_row.generation<>original.generation+1 OR current_row.updated_at<=original.updated_at THEN
    RAISE EXCEPTION 'C2c1 valid write did not persist and advance exact token';
  END IF;
  RAISE NOTICE 'PASS C2c1 valid write and server-owned token advance';
  checked := checked+1;

  result := protected_contract_test.guarded_protected_write(target_code,1,original.generation,original.updated_at,edited_data);
  IF result IS DISTINCT FROM 'conflict' OR
     (SELECT to_jsonb(d) FROM public.protected_dataset d WHERE code=target_code) IS DISTINCT FROM to_jsonb(current_row) THEN
    RAISE EXCEPTION 'C2c1 stale replay accepted or changed row';
  END IF;
  RAISE NOTICE 'PASS C2c1 stale replay leaves committed row unchanged';
  checked := checked+1;

  -- A transaction abort after a successful function call must not persist it.
  BEGIN
    result := protected_contract_test.guarded_protected_write(target_code,1,current_row.generation,current_row.updated_at,retired_data);
    IF result IS DISTINCT FROM 'ok' THEN RAISE EXCEPTION 'C2c1 valid retirement unexpectedly refused'; END IF;
    RAISE EXCEPTION USING ERRCODE='P7777', MESSAGE='synthetic rollback';
  EXCEPTION WHEN SQLSTATE 'P7777' THEN NULL;
  END;
  IF (SELECT to_jsonb(d) FROM public.protected_dataset d WHERE code=target_code) IS DISTINCT FROM to_jsonb(current_row) THEN
    RAISE EXCEPTION 'C2c1 rollback did not preserve previous committed snapshot';
  END IF;
  RAISE NOTICE 'PASS C2c1 subtransaction rollback preserves payload and token';
  checked := checked+1;

  original := current_row;
  result := protected_contract_test.guarded_protected_write(target_code,1,original.generation,original.updated_at,retired_data);
  SELECT * INTO STRICT current_row FROM public.protected_dataset WHERE code=target_code;
  IF result IS DISTINCT FROM 'ok' OR current_row.data IS DISTINCT FROM retired_data
     OR current_row.generation<>original.generation+1 OR current_row.updated_at<=original.updated_at THEN
    RAISE EXCEPTION 'C2c1 retirement and ledger did not commit together';
  END IF;
  RAISE NOTICE 'PASS C2c1 measured-cup retirement and ledger persist together';
  checked := checked+1;

  result := protected_contract_test.guarded_protected_write(target_code,1,current_row.generation,current_row.updated_at,
    retired_data||jsonb_build_object('logs',jsonb_build_array(cup||'{"id":"cup-new"}'),
      'extractionRecords',jsonb_build_array(observation||'{"logId":"cup-new"}')));
  IF result IS DISTINCT FROM 'live_retired_extraction' OR
     (SELECT to_jsonb(d) FROM public.protected_dataset d WHERE code=target_code) IS DISTINCT FROM to_jsonb(current_row) THEN
    RAISE EXCEPTION 'C2c1 fresh CAS allowed retired observation replay';
  END IF;
  RAISE NOTICE 'PASS C2c1 retired observation replay refused even with fresh CAS';
  checked := checked+1;

  IF (SELECT jsonb_agg(to_jsonb(d) ORDER BY d.code) FROM public.protected_dataset d WHERE d.code<>target_code)
     IS DISTINCT FROM other_rows THEN
    RAISE EXCEPTION 'C2c1 unrelated protected rows changed';
  END IF;
  RAISE NOTICE 'PASS C2c1 other rows unchanged; API roles denied';
  checked := checked+1;
  RAISE NOTICE 'PASS C2c1 guarded CAS: % checks',checked;
END;
$test$;
ROLLBACK;
DO $cleanup$
BEGIN
 IF to_regnamespace('protected_contract_test') IS NOT NULL OR
    EXISTS(SELECT 1 FROM public.protected_dataset WHERE code='QA-C2C1-GUARDED-WRITE') THEN
   RAISE EXCEPTION 'C2c1 disposable objects or row remained';
 END IF;
END;
$cleanup$;
