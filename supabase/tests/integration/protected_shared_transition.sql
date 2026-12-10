-- C2a (#165): pure shared identity / tombstone transition validator.
-- Disposable PostgreSQL only. Load this and protected_shared_transition.test.sql
-- in ONE psql session. Roll back the private schema before starting PostgREST.
-- Not a deployable migration, trigger, authorization or full payload validator.
BEGIN;
CREATE SCHEMA protected_contract_test;
REVOKE ALL ON SCHEMA protected_contract_test FROM PUBLIC, anon, authenticated, service_role;
CREATE FUNCTION protected_contract_test.validate_shared_transition(before_data jsonb, after_data jsonb)
RETURNS text
LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER
SET search_path = pg_catalog
AS $validator$
DECLARE
  collections constant text[] := ARRAY['recipes','sessions','beans','logs','grindChecks','dialInProfiles'];
  -- ECMAScript String.trim whitespace/line terminator set. Check emptiness
  -- without normalizing the ID, whose identity is the exact original string.
  trim_chars constant text := U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF';
  snapshot jsonb;
  phase integer;
  total_count bigint;
  distinct_count bigint;
  live_ids jsonb;
  before_ids jsonb;
  after_ids jsonb;
BEGIN
  -- Validate both snapshots; an ambiguous prior state must not be sanitized
  -- or silently promoted. Only the six shared namespaces are checked here.
  FOR phase IN 1..2 LOOP
    snapshot := CASE WHEN phase = 1 THEN before_data ELSE after_data END;
    IF jsonb_typeof(snapshot) IS DISTINCT FROM 'object' THEN
      RETURN 'invalid_snapshot';
    END IF;
    IF EXISTS (
      SELECT 1 FROM unnest(collections) AS c(name)
      WHERE jsonb_typeof(snapshot -> c.name) IS DISTINCT FROM 'array'
    ) THEN
      RETURN 'invalid_collection';
    END IF;
    IF jsonb_typeof(snapshot -> 'deleted') IS DISTINCT FROM 'object' THEN
      RETURN 'invalid_markers';
    END IF;

    IF EXISTS (
      SELECT 1 FROM unnest(collections) AS c(name)
      CROSS JOIN LATERAL jsonb_array_elements(snapshot -> c.name) AS item(value)
      WHERE jsonb_typeof(item.value) IS DISTINCT FROM 'object'
         OR jsonb_typeof(item.value -> 'id') IS DISTINCT FROM 'string'
         OR btrim(item.value ->> 'id', trim_chars) = ''
    ) THEN
      RETURN 'invalid_id';
    END IF;

    IF EXISTS (
      SELECT 1 FROM jsonb_each(snapshot -> 'deleted') AS marker
      WHERE btrim(marker.key, trim_chars) = ''
         OR jsonb_typeof(marker.value) IS DISTINCT FROM 'number'
    ) THEN
      RETURN 'invalid_markers';
    END IF;
    -- After checking JSON types, compare numeric values without coercion.
    -- Reject magnitudes beyond the finite JavaScript-number range.
    IF EXISTS (
      SELECT 1 FROM jsonb_each(snapshot -> 'deleted') AS marker
      WHERE abs(marker.value::numeric) > 1.7976931348623157e308::numeric
    ) THEN
      RETURN 'invalid_markers';
    END IF;

    SELECT count(*), count(DISTINCT (item.value ->> 'id') COLLATE "C"),
           coalesce(jsonb_object_agg(item.value ->> 'id', c.name), '{}'::jsonb)
      INTO total_count, distinct_count, live_ids
    FROM unnest(collections) AS c(name)
    CROSS JOIN LATERAL jsonb_array_elements(snapshot -> c.name) AS item(value);
    IF total_count <> distinct_count THEN
      RETURN 'duplicate_id';
    END IF;

    -- Terminal retirement is independent of timestamps and CAS generation.
    IF EXISTS (
      SELECT 1 FROM jsonb_each(live_ids) AS live
      WHERE (snapshot -> 'deleted') ? live.key
    ) THEN
      RETURN 'live_retired_id';
    END IF;
    IF phase = 1 THEN before_ids := live_ids;
    ELSE after_ids := live_ids;
    END IF;
  END LOOP;

  IF EXISTS (
    SELECT 1 FROM jsonb_each(before_data -> 'deleted') AS marker
    WHERE NOT ((after_data -> 'deleted') ? marker.key)
  ) THEN
    RETURN 'retired_marker_removed';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_each(before_data -> 'deleted') AS marker
    WHERE ((after_data -> 'deleted') -> marker.key)::numeric < marker.value::numeric
  ) THEN
    RETURN 'retired_marker_rollback';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_each_text(before_ids) AS live(id, collection)
    WHERE NOT (after_ids ? live.id)
      AND NOT ((after_data -> 'deleted') ? live.id)
  ) THEN
    RETURN 'missing_retirement';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_each_text(before_ids) AS live(id, collection)
    WHERE after_ids ? live.id
      AND (after_ids ->> live.id) IS DISTINCT FROM live.collection
  ) THEN
    RETURN 'collection_changed';
  END IF;

  -- This function returns only a code. Unknown fields, measurement envelopes,
  -- timestamps other than tombstones, and all stored rows remain untouched.
  RETURN 'ok';
END;
$validator$;
REVOKE ALL ON FUNCTION protected_contract_test.validate_shared_transition(jsonb, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
