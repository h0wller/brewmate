DO $test$
DECLARE
  empty_data jsonb := '{"recipes":[],"sessions":[],"beans":[],"logs":[],"grindChecks":[],"dialInProfiles":[],"deleted":{}}';
  cup_a jsonb := '{"id":"cup-a","createdAt":100,"startedAt":200,"updatedAt":300}';
  cup_b jsonb := '{"id":"cup-b","createdAt":101,"startedAt":201,"updatedAt":301}';
  obs_a jsonb := '{"version":1,"id":"obs-a","logId":"cup-a","cupAnchor":{"createdAt":100,"startedAt":200},"measurement":{"version":999,"opaque":[1,2]}}';
  obs_a2 jsonb;
  obs_b jsonb := '{"version":1,"id":"obs-b","logId":"cup-b","cupAnchor":{"createdAt":101,"startedAt":201},"measurement":{"version":1,"opaque":"unchanged"}}';
  witness jsonb := '{"logId":"cup-a","cupAnchor":{"createdAt":100,"startedAt":200},"deletedAt":400}';
  ledger jsonb;
  live_data jsonb;
  retired_data jsonb;
  example record;
  result text;
  role_name text;
  failures integer := 0;
  checked integer := 0;
BEGIN
  obs_a2 := obs_a || '{"id":"obs-a2"}';
  ledger := jsonb_build_object('obs-a',witness,'obs-a2',witness);
  live_data := empty_data || jsonb_build_object('logs',jsonb_build_array(cup_a,cup_b),'extractionRecords',jsonb_build_array(obs_a,obs_a2,obs_b));
  retired_data := empty_data || jsonb_build_object('logs',jsonb_build_array(cup_b),'extractionRecords',jsonb_build_array(obs_b),'deleted','{"cup-a":400}'::jsonb,'retiredExtractionIds',ledger);
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF has_schema_privilege(role_name,'protected_contract_test','USAGE')
       OR has_function_privilege(role_name,'protected_contract_test.validate_retirement_transition(jsonb,jsonb)','EXECUTE') THEN
      RAISE EXCEPTION 'C2b2 private validator exposed';
    END IF;
  END LOOP;
  FOR example IN SELECT * FROM (VALUES
    ('no-op legacy',empty_data,empty_data,'ok'),
    ('introduce empty ledger',empty_data,empty_data||'{"retiredExtractionIds":{}}','ok'),
    ('no-op live',live_data,live_data,'ok'),
    ('retire two observations atomically',live_data,retired_data,'ok'),
    ('retry exact retirement snapshot',retired_data,retired_data,'ok'),
    ('later parent marker increases, immutable ledger stays',retired_data,retired_data||'{"deleted":{"cup-a":500}}','ok'),
    ('new observation on surviving cup',retired_data,retired_data||jsonb_build_object('extractionRecords',jsonb_build_array(obs_b,obs_b||'{"id":"obs-new"}')),'ok'),
    ('absent old revision uses zero',live_data||jsonb_build_object('logs',jsonb_build_array(cup_a-'updatedAt',cup_b)),retired_data,'ok'),
    ('invalid ledger null',live_data,live_data||'{"retiredExtractionIds":null}','invalid_retirement_ledger'),
    ('invalid ledger array',live_data,live_data||'{"retiredExtractionIds":[]}','invalid_retirement_ledger'),
    ('malformed ledger value',live_data,retired_data||'{"retiredExtractionIds":{"obs-a":null}}','invalid_retirement_ledger'),
    ('ledger witness extra field',live_data,retired_data||jsonb_build_object('retiredExtractionIds',ledger||jsonb_build_object('obs-a',witness||'{"extra":true}')),'invalid_retirement_ledger'),
    ('ledger missing parent marker',retired_data,retired_data||'{"deleted":{}}','retired_marker_removed'),
    ('ledger omitted later',retired_data,retired_data-'retiredExtractionIds','retirement_ledger_removed'),
    ('ledger key removed',retired_data,retired_data||jsonb_build_object('retiredExtractionIds',ledger-'obs-a'),'retirement_entry_removed'),
    ('ledger witness rewritten',retired_data,retired_data||jsonb_build_object('retiredExtractionIds',ledger||jsonb_build_object('obs-a',witness||'{"cupAnchor":{"createdAt":99,"startedAt":200}}')),'retirement_entry_changed'),
    ('recreate retired observation on other live cup',retired_data,retired_data||jsonb_build_object('extractionRecords',jsonb_build_array(obs_b,obs_b||'{"id":"obs-a"}')),'live_retired_extraction'),
    ('recreate retired observation with new cup and fresh marker',retired_data,retired_data||jsonb_build_object('logs',jsonb_build_array(cup_b,cup_a||'{"id":"cup-new"}'),'extractionRecords',jsonb_build_array(obs_b,obs_a||'{"logId":"cup-new"}')),'live_retired_extraction'),
    ('delete observation while parent remains live',live_data,live_data||jsonb_build_object('extractionRecords',jsonb_build_array(obs_a2,obs_b)),'extraction_removed_without_parent_retirement'),
    ('retire cup but omit observation ledger',live_data,retired_data-'retiredExtractionIds','missing_observation_retirement'),
    ('retire cup but omit one observation ledger entry',live_data,retired_data||jsonb_build_object('retiredExtractionIds',ledger-'obs-a2'),'missing_observation_retirement'),
    ('retain orphan observation after cup deletion',live_data,retired_data||jsonb_build_object('extractionRecords',jsonb_build_array(obs_a2,obs_b)),'unverified_cup'),
    ('retire cup without parent tombstone',live_data,retired_data||'{"deleted":{}}','missing_retirement'),
    ('stale parent tombstone',live_data,retired_data||jsonb_build_object('deleted','{"cup-a":299}'::jsonb,'retiredExtractionIds',jsonb_build_object('obs-a',witness||'{"deletedAt":299}','obs-a2',witness||'{"deletedAt":299}')),'stale_parent_retirement'),
    ('invalid prior parent revision',live_data||jsonb_build_object('logs',jsonb_build_array(cup_a||'{"updatedAt":"300"}',cup_b)),retired_data,'invalid_parent_revision'),
    ('new witness timestamp differs from parent tombstone',live_data,retired_data||jsonb_build_object('retiredExtractionIds',ledger||jsonb_build_object('obs-a',witness||'{"deletedAt":399}')),'retirement_witness_mismatch'),
    ('new witness anchor differs',live_data,retired_data||jsonb_build_object('retiredExtractionIds',ledger||jsonb_build_object('obs-a',witness||'{"cupAnchor":{"createdAt":99,"startedAt":200}}')),'retirement_witness_mismatch'),
    ('fabricated ledger ID',live_data,retired_data||jsonb_build_object('retiredExtractionIds',ledger||jsonb_build_object('fabricated',witness)),'fabricated_observation_retirement'),
    ('unrelated observation lost',live_data,retired_data||'{"extractionRecords":[]}','extraction_removed_without_parent_retirement'),
    ('surviving measurement changed',live_data,retired_data||jsonb_build_object('extractionRecords',jsonb_build_array(obs_b||'{"measurement":42}')),'immutable_extraction_changed'),
    ('collection omitted after present',live_data,retired_data-'extractionRecords','extraction_collection_removed'),
    ('unanchored historical before refused',live_data||jsonb_build_object('extractionRecords',jsonb_build_array(obs_a-'cupAnchor',obs_a2,obs_b)),retired_data,'unverified_cup'),
    ('old malformed ledger with missing parent marker',empty_data||jsonb_build_object('retiredExtractionIds',ledger),empty_data||jsonb_build_object('retiredExtractionIds',ledger),'invalid_retirement_ledger'),
    ('old ledger timestamp exceeds parent marker',retired_data||'{"deleted":{"cup-a":399}}',retired_data,'invalid_retirement_ledger')
  ) AS t(label,before_data,after_data,expected) LOOP
    result := protected_contract_test.validate_retirement_transition(example.before_data,example.after_data);
    checked := checked+1;
    IF result IS DISTINCT FROM example.expected THEN
      failures := failures+1;
      RAISE NOTICE 'FAIL C2b2 %: expected %, got %',example.label,example.expected,result;
    ELSE
      RAISE NOTICE 'PASS C2b2 %',example.label;
    END IF;
  END LOOP;
  IF failures<>0 THEN RAISE EXCEPTION 'C2b2 retirement: % of % checks failed',failures,checked; END IF;
  RAISE NOTICE 'PASS C2b2 retirement: % checks; API roles denied',checked;
END;
$test$;
ROLLBACK;
DO $cleanup$
BEGIN
 IF to_regnamespace('protected_contract_test') IS NOT NULL THEN RAISE EXCEPTION 'C2b2 schema remained'; END IF;
END;
$cleanup$;
