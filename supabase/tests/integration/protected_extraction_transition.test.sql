-- C2b1: live immutable observations only; no automatic deletion/pruning.
DO $tests$
DECLARE
  empty_snapshot jsonb := '{"recipes":[],"sessions":[],"beans":[],"logs":[],"grindChecks":[],"dialInProfiles":[],"deleted":{}}';
  cup jsonb := '{"id":"cup-a","createdAt":100,"startedAt":200,"updatedAt":300}';
  other_cup jsonb := '{"id":"cup-b","createdAt":101,"startedAt":201,"updatedAt":301}';
  observation jsonb := '{"version":1,"id":"obs-a","logId":"cup-a","cupAnchor":{"createdAt":100,"startedAt":200},"measurement":{"version":999,"opaque":[null,2,"coffee"]},"future":{"v":1}}';
  cup_snapshot jsonb;
  two_cups jsonb;
  live_snapshot jsonb;
  retired_snapshot jsonb;
  role_name text;
  example record;
  result text;
  failures integer := 0;
  checked integer := 0;
BEGIN
  cup_snapshot := empty_snapshot || jsonb_build_object('logs', jsonb_build_array(cup));
  two_cups := empty_snapshot || jsonb_build_object('logs', jsonb_build_array(cup, other_cup));
  live_snapshot := cup_snapshot || jsonb_build_object('extractionRecords', jsonb_build_array(observation));
  retired_snapshot := empty_snapshot || '{"deleted":{"cup-a":400}}';
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF has_schema_privilege(role_name, 'protected_contract_test', 'USAGE')
       OR has_function_privilege(role_name, 'protected_contract_test.validate_extraction_transition(jsonb,jsonb)', 'EXECUTE') THEN
      RAISE EXCEPTION 'C2b1 private validator exposed to API role %', role_name;
    END IF;
  END LOOP;

  FOR example IN SELECT * FROM (VALUES
    ('no observation collection in either snapshot', empty_snapshot, empty_snapshot, 'ok'),
    ('introduce explicit empty collection', empty_snapshot, empty_snapshot || '{"extractionRecords":[]}', 'ok'),
    ('new anchored observation', cup_snapshot, live_snapshot, 'ok'),
    ('same immutable observation', live_snapshot, live_snapshot, 'ok'),
    ('unrelated cup edit', live_snapshot, live_snapshot || jsonb_build_object('logs', jsonb_build_array(cup || '{"updatedAt":400,"note":"changed"}')), 'ok'),
    ('additional observation for same cup', live_snapshot, live_snapshot || jsonb_build_object('extractionRecords', jsonb_build_array(observation, observation || '{"id":"obs-b"}')), 'ok'),
    ('array order irrelevant to observation identity', live_snapshot || jsonb_build_object('extractionRecords', jsonb_build_array(observation, observation || '{"id":"obs-b"}')), live_snapshot || jsonb_build_object('extractionRecords', jsonb_build_array(observation || '{"id":"obs-b"}', observation)), 'ok'),
    ('opaque measurement JSON accepted unchanged', cup_snapshot, live_snapshot || jsonb_build_object('extractionRecords', jsonb_build_array(observation || '{"measurement":{"version":1000,"unknown":{"payload":[1,2,3]}}}')), 'ok'),
    ('shared retirement rules remain authoritative', empty_snapshot || '{"deleted":{"cup-a":50}}', live_snapshot, 'retired_marker_removed'),
    ('invalid before snapshot', NULL::jsonb, empty_snapshot, 'invalid_snapshot'),
    ('explicit null collection', cup_snapshot, cup_snapshot || '{"extractionRecords":null}', 'invalid_extraction'),
    ('staged wrapper', cup_snapshot, cup_snapshot || '{"extractionRecords":{"version":1,"records":[],"staged":[]}}', 'invalid_extraction'),
    ('omission even after explicit empty collection', cup_snapshot || '{"extractionRecords":[]}', cup_snapshot, 'extraction_collection_removed'),
    ('omission after nonempty collection', live_snapshot, cup_snapshot, 'extraction_collection_removed'),
    ('invalid outer version', cup_snapshot, cup_snapshot || jsonb_build_object('extractionRecords', jsonb_build_array(observation || '{"version":2}')), 'invalid_extraction'),
    ('blank observation ID', cup_snapshot, cup_snapshot || jsonb_build_object('extractionRecords', jsonb_build_array(observation || '{"id":"\u00a0"}')), 'invalid_extraction'),
    ('observation ID equals parent', cup_snapshot, cup_snapshot || jsonb_build_object('extractionRecords', jsonb_build_array(observation || '{"id":"cup-a"}')), 'invalid_extraction'),
    ('missing measurement', cup_snapshot, cup_snapshot || jsonb_build_object('extractionRecords', jsonb_build_array(observation - 'measurement')), 'invalid_extraction'),
    ('missing anchor', cup_snapshot, cup_snapshot || jsonb_build_object('extractionRecords', jsonb_build_array(observation - 'cupAnchor')), 'unverified_cup'),
    ('string anchor', cup_snapshot, cup_snapshot || jsonb_build_object('extractionRecords', jsonb_build_array(observation || '{"cupAnchor":{"createdAt":"100","startedAt":200}}')), 'unverified_cup'),
    ('out-of-range anchor', cup_snapshot, cup_snapshot || jsonb_build_object('extractionRecords', jsonb_build_array(observation || '{"cupAnchor":{"createdAt":1e400,"startedAt":200}}')), 'unverified_cup'),
    ('wrong createdAt', cup_snapshot, cup_snapshot || jsonb_build_object('extractionRecords', jsonb_build_array(observation || '{"cupAnchor":{"createdAt":101,"startedAt":200}}')), 'unverified_cup'),
    ('wrong startedAt', cup_snapshot, cup_snapshot || jsonb_build_object('extractionRecords', jsonb_build_array(observation || '{"cupAnchor":{"createdAt":100,"startedAt":201}}')), 'unverified_cup'),
    ('absent parent', empty_snapshot, empty_snapshot || jsonb_build_object('extractionRecords', jsonb_build_array(observation)), 'unverified_cup'),
    ('retired parent cannot receive new observation', retired_snapshot, retired_snapshot || jsonb_build_object('extractionRecords', jsonb_build_array(observation)), 'unverified_cup'),
    ('duplicate identical observation', cup_snapshot, live_snapshot || jsonb_build_object('extractionRecords', jsonb_build_array(observation, observation)), 'duplicate_extraction_id'),
    ('duplicate conflicting observation', cup_snapshot, live_snapshot || jsonb_build_object('extractionRecords', jsonb_build_array(observation, observation || '{"measurement":42}')), 'duplicate_extraction_id'),
    ('measurement mutated', live_snapshot, live_snapshot || jsonb_build_object('extractionRecords', jsonb_build_array(observation || '{"measurement":42}')), 'immutable_extraction_changed'),
    ('unknown envelope metadata removed', live_snapshot, live_snapshot || jsonb_build_object('extractionRecords', jsonb_build_array(observation - 'future')), 'immutable_extraction_changed'),
    ('existing observation rebound to valid second cup', two_cups || jsonb_build_object('extractionRecords', jsonb_build_array(observation)), two_cups || jsonb_build_object('extractionRecords', jsonb_build_array(observation || '{"logId":"cup-b","cupAnchor":{"createdAt":101,"startedAt":201}}')), 'immutable_extraction_changed'),
    ('same parent ID replaced with a different cup', live_snapshot, live_snapshot || jsonb_build_object('logs', jsonb_build_array(cup || '{"startedAt":201}')), 'unverified_cup'),
    ('existing observation disappears', live_snapshot, cup_snapshot || '{"extractionRecords":[]}', 'extraction_removed'),
    ('existing observation ID replaced', live_snapshot, live_snapshot || jsonb_build_object('extractionRecords', jsonb_build_array(observation || '{"id":"obs-b"}')), 'extraction_removed'),
    ('measured cup retirement with removal deferred', live_snapshot, retired_snapshot || '{"extractionRecords":[]}', 'extraction_removed'),
    ('measured cup retirement with orphan deferred', live_snapshot, retired_snapshot || jsonb_build_object('extractionRecords', jsonb_build_array(observation)), 'unverified_cup'),
    ('ambiguous before cannot be repaired silently', cup_snapshot || jsonb_build_object('extractionRecords', jsonb_build_array(observation - 'cupAnchor')), live_snapshot, 'unverified_cup')
  ) AS t(label, before_data, after_data, expected) LOOP
    result := protected_contract_test.validate_extraction_transition(example.before_data, example.after_data);
    checked := checked + 1;
    IF result IS DISTINCT FROM example.expected THEN
      failures := failures + 1;
      RAISE NOTICE 'FAIL C2b1 %: expected %, got %', example.label, example.expected, result;
    ELSE
      RAISE NOTICE 'PASS C2b1 %', example.label;
    END IF;
  END LOOP;

  IF failures <> 0 THEN
    RAISE EXCEPTION 'C2b1 extraction transition: % of % checks failed', failures, checked;
  END IF;
  RAISE NOTICE 'PASS C2b1 extraction transition: % checks; API roles denied', checked;
END;
$tests$;

ROLLBACK;
DO $cleanup$
BEGIN
  IF to_regnamespace('protected_contract_test') IS NOT NULL THEN
    RAISE EXCEPTION 'C2b1 disposable validator schema remained after rollback';
  END IF;
END;
$cleanup$;
