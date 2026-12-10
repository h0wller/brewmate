-- C2a acceptance: synthetic inputs, no live database or client write paths.
DO $tests$
DECLARE
  empty_snapshot jsonb := '{"recipes":[],"sessions":[],"beans":[],"logs":[],"grindChecks":[],"dialInProfiles":[],"deleted":{}}';
  live_snapshot jsonb := empty_snapshot || '{"recipes":[{"id":"a","updatedAt":10,"opaque":{"version":999}}]}';
  retired_snapshot jsonb := empty_snapshot || '{"deleted":{"a":50}}';
  restored_snapshot jsonb := retired_snapshot || '{"recipes":[{"id":"new-a","updatedAt":60}]}';
  role_name text;
  example record;
  result text;
  failures integer := 0;
  checked integer := 0;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF has_schema_privilege(role_name, 'protected_contract_test', 'USAGE')
       OR has_function_privilege(role_name, 'protected_contract_test.validate_shared_transition(jsonb,jsonb)', 'EXECUTE') THEN
      RAISE EXCEPTION 'C2a private validator exposed to API role %', role_name;
    END IF;
  END LOOP;

  FOR example IN SELECT * FROM (VALUES
    ('empty no-op', empty_snapshot, empty_snapshot, 'ok'),
    ('new recipe', empty_snapshot, live_snapshot, 'ok'),
    ('same-ID edit', live_snapshot, live_snapshot || '{"recipes":[{"id":"a","updatedAt":20,"opaque":{"version":999}}]}', 'ok'),
    ('explicit retirement', live_snapshot, retired_snapshot, 'ok'),
    ('explicit restore with NEW ID', retired_snapshot, restored_snapshot, 'ok'),
    ('marker increases', retired_snapshot, empty_snapshot || '{"deleted":{"a":51}}', 'ok'),
    ('retired-only marker', empty_snapshot, empty_snapshot || '{"deleted":{"__proto__":50}}', 'ok'),
    ('exact IDs not case-folded', empty_snapshot, empty_snapshot || '{"recipes":[{"id":"a"},{"id":"A"},{"id":" a "}]}', 'ok'),
    ('unknown metadata not interpreted by this slice', empty_snapshot, empty_snapshot || '{"photoProfiles":[{"opaque":true}],"extractionRecords":{"future":true},"future":{"v":999}}', 'ok'),
    ('null before', NULL::jsonb, empty_snapshot, 'invalid_snapshot'),
    ('JSON null after', empty_snapshot, 'null'::jsonb, 'invalid_snapshot'),
    ('missing collection', empty_snapshot, empty_snapshot - 'grindChecks', 'invalid_collection'),
    ('non-array collection', empty_snapshot, empty_snapshot || '{"sessions":{}}', 'invalid_collection'),
    ('invalid marker map', empty_snapshot, empty_snapshot || '{"deleted":[]}', 'invalid_markers'),
    ('numeric entity ID', empty_snapshot, empty_snapshot || '{"logs":[{"id":42}]}', 'invalid_id'),
    ('missing entity ID', empty_snapshot, empty_snapshot || '{"beans":[{}]}', 'invalid_id'),
    ('Unicode blank ID', empty_snapshot, empty_snapshot || '{"recipes":[{"id":"\u00a0\u2003"}]}', 'invalid_id'),
    ('duplicate within collection', empty_snapshot, empty_snapshot || '{"recipes":[{"id":"a"},{"id":"a"}]}', 'duplicate_id'),
    ('duplicate across collections', empty_snapshot, live_snapshot || '{"logs":[{"id":"a"}]}', 'duplicate_id'),
    ('string marker', empty_snapshot, empty_snapshot || '{"deleted":{"a":"50"}}', 'invalid_markers'),
    ('out-of-range marker', empty_snapshot, empty_snapshot || '{"deleted":{"a":1e400}}', 'invalid_markers'),
    ('blank marker ID', empty_snapshot, empty_snapshot || '{"deleted":{"\u00a0":50}}', 'invalid_markers'),
    ('newer live record with retired ID', retired_snapshot, retired_snapshot || '{"recipes":[{"id":"a","updatedAt":100}]}', 'live_retired_id'),
    ('older live record with retired ID', retired_snapshot, retired_snapshot || '{"recipes":[{"id":"a","updatedAt":1}]}', 'live_retired_id'),
    ('ambiguous before must be refused too', retired_snapshot || '{"recipes":[{"id":"a"}]}', retired_snapshot, 'live_retired_id'),
    ('marker disappears', retired_snapshot, empty_snapshot, 'retired_marker_removed'),
    ('marker rolls back', retired_snapshot, empty_snapshot || '{"deleted":{"a":49}}', 'retired_marker_rollback'),
    ('live record disappears without marker', live_snapshot, empty_snapshot, 'missing_retirement'),
    ('live ID moved into another collection', live_snapshot, empty_snapshot || '{"logs":[{"id":"a","updatedAt":100}]}', 'collection_changed'),
    ('prototype-like ID is still retired', empty_snapshot || '{"deleted":{"__proto__":50}}',
      empty_snapshot || '{"deleted":{"__proto__":50},"recipes":[{"id":"__proto__","updatedAt":100}]}', 'live_retired_id')
  ) AS t(label, before_data, after_data, expected) LOOP
    result := protected_contract_test.validate_shared_transition(example.before_data, example.after_data);
    checked := checked + 1;
    IF result IS DISTINCT FROM example.expected THEN
      failures := failures + 1;
      RAISE NOTICE 'FAIL C2a %: expected %, got %', example.label, example.expected, result;
    ELSE
      RAISE NOTICE 'PASS C2a %', example.label;
    END IF;
  END LOOP;

  IF failures <> 0 THEN
    RAISE EXCEPTION 'C2a shared transition: % of % checks failed', failures, checked;
  END IF;
  RAISE NOTICE 'PASS C2a shared transition: % checks; API roles denied', checked;
END;
$tests$;

ROLLBACK;
DO $cleanup$
BEGIN
  IF to_regnamespace('protected_contract_test') IS NOT NULL THEN
    RAISE EXCEPTION 'C2a disposable validator schema remained after rollback';
  END IF;
END;
$cleanup$;
