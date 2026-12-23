-- C2b1 (#169): live-only immutable extraction observation transitions.
-- Load after protected_shared_transition.sql, in the same disposable
-- transaction. Never install this as a production function or write trigger.
CREATE FUNCTION protected_contract_test.validate_extraction_transition(before_data jsonb, after_data jsonb)
RETURNS text
LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER
SET search_path = pg_catalog
AS $validator$
DECLARE
  trim_chars constant text := U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF';
  shared_result text;
  snapshot jsonb;
  phase integer;
  observations jsonb;
  parents jsonb;
  observation jsonb;
  parent jsonb;
  anchor jsonb;
  total_count bigint;
  distinct_count bigint;
  observation_map jsonb;
  before_records jsonb;
  after_records jsonb;
BEGIN
  shared_result := protected_contract_test.validate_shared_transition(before_data, after_data);
  IF shared_result IS DISTINCT FROM 'ok' THEN
    RETURN shared_result;
  END IF;

  FOR phase IN 1..2 LOOP
    snapshot := CASE WHEN phase = 1 THEN before_data ELSE after_data END;
    -- Missing is a historical format, explicit null is not an array.
    observations := coalesce(snapshot -> 'extractionRecords', '[]'::jsonb);
    IF jsonb_typeof(observations) IS DISTINCT FROM 'array' THEN
      RETURN 'invalid_extraction';
    END IF;

    IF EXISTS (
      SELECT 1 FROM jsonb_array_elements(observations) AS item(value)
      WHERE jsonb_typeof(item.value) IS DISTINCT FROM 'object'
         OR (item.value -> 'version') IS DISTINCT FROM '1'::jsonb
         OR jsonb_typeof(item.value -> 'id') IS DISTINCT FROM 'string'
         OR jsonb_typeof(item.value -> 'logId') IS DISTINCT FROM 'string'
         OR btrim(item.value ->> 'id', trim_chars) = ''
         OR btrim(item.value ->> 'logId', trim_chars) = ''
         OR (item.value -> 'id') = (item.value -> 'logId')
         OR NOT (item.value ? 'measurement')
    ) THEN
      RETURN 'invalid_extraction';
    END IF;

    SELECT count(*), count(DISTINCT (item.value ->> 'id') COLLATE "C"),
           coalesce(jsonb_object_agg(item.value ->> 'id', item.value), '{}'::jsonb)
      INTO total_count, distinct_count, observation_map
    FROM jsonb_array_elements(observations) AS item(value);
    IF total_count <> distinct_count THEN
      RETURN 'duplicate_extraction_id';
    END IF;

    -- C2a proved unique live log IDs and no live/retired coexistence.
    SELECT coalesce(jsonb_object_agg(item.value ->> 'id', item.value), '{}'::jsonb)
      INTO parents
    FROM jsonb_array_elements(snapshot -> 'logs') AS item(value);

    FOR observation IN SELECT item.value FROM jsonb_array_elements(observations) AS item(value) LOOP
      -- Match src/extraction/records.ts canonical(entry, 0). The record
      -- itself is depth 0; each array element or object value adds one.
      -- Include unknown envelope and anchor metadata, and empty containers.
      -- Stop expanding at depth 129: no truncation, rewriting or fallback.
      -- This bound addresses depth only, not JSONB/JS numeric equivalence.
      IF EXISTS (
        WITH RECURSIVE nodes(value, depth) AS (
          SELECT observation, 0
          UNION ALL
          SELECT child.value, nodes.depth + 1
          FROM nodes
          CROSS JOIN LATERAL (
            SELECT a.value FROM jsonb_array_elements(
              CASE WHEN jsonb_typeof(nodes.value) = 'array' THEN nodes.value ELSE '[]'::jsonb END
            ) AS a(value)
            UNION ALL
            SELECT o.value FROM jsonb_each(
              CASE WHEN jsonb_typeof(nodes.value) = 'object' THEN nodes.value ELSE '{}'::jsonb END
            ) AS o(key, value)
          ) AS child
          WHERE nodes.depth < 129
        )
        SELECT 1 FROM nodes WHERE depth > 128
      ) THEN
        RETURN 'invalid_extraction';
      END IF;

      anchor := observation -> 'cupAnchor';
      IF jsonb_typeof(anchor) IS DISTINCT FROM 'object'
         OR jsonb_typeof(anchor -> 'createdAt') IS DISTINCT FROM 'number'
         OR jsonb_typeof(anchor -> 'startedAt') IS DISTINCT FROM 'number' THEN
        RETURN 'unverified_cup';
      END IF;
      -- Numeric casts occur only after JSON type validation. This is a
      -- finite-range bound, not a proof of JavaScript numeric equivalence.
      IF abs((anchor -> 'createdAt')::numeric) > 1.7976931348623157e308::numeric
         OR abs((anchor -> 'startedAt')::numeric) > 1.7976931348623157e308::numeric THEN
        RETURN 'unverified_cup';
      END IF;
      parent := parents -> (observation ->> 'logId');
      IF parent IS NULL
         OR (parent -> 'createdAt') IS DISTINCT FROM (anchor -> 'createdAt')
         OR (parent -> 'startedAt') IS DISTINCT FROM (anchor -> 'startedAt') THEN
        RETURN 'unverified_cup';
      END IF;
    END LOOP;

    IF phase = 1 THEN before_records := observation_map;
    ELSE after_records := observation_map;
    END IF;
  END LOOP;

  IF (before_data ? 'extractionRecords') AND NOT (after_data ? 'extractionRecords') THEN
    RETURN 'extraction_collection_removed';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_each(before_records) AS previous
    WHERE NOT (after_records ? previous.key)
  ) THEN
    -- No pruning in this slice. Measured-cup retirement requires its own
    -- explicit deletion witness and durable observation-ID retirement.
    RETURN 'extraction_removed';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_each(before_records) AS previous
    WHERE (after_records -> previous.key) IS DISTINCT FROM previous.value
  ) THEN
    -- Full JSONB value equality includes opaque measurement and envelope
    -- metadata. It does not establish original JSON bytes or key order.
    RETURN 'immutable_extraction_changed';
  END IF;

  RETURN 'ok';
END;
$validator$;
REVOKE ALL ON FUNCTION protected_contract_test.validate_extraction_transition(jsonb, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
