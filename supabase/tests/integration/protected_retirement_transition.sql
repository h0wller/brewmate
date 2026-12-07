-- C2b2 (#171): experimental append-only retirement ledger, disposable only.
-- This validates a proposed atomic snapshot transition, not user intent,
-- authorization, persistence, or a deployable deletion/restore policy.
CREATE FUNCTION protected_contract_test.validate_retirement_transition(before_data jsonb, after_data jsonb)
RETURNS text LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path = pg_catalog
AS $validator$
DECLARE
  trim_chars constant text := U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF';
  max_number constant numeric := 1.7976931348623157e308::numeric;
  outcome text;
  snapshot jsonb;
  phase integer;
  ledger jsonb;
  live_records jsonb;
  before_ledger jsonb;
  after_ledger jsonb;
  before_records jsonb;
  after_records jsonb;
  before_parents jsonb;
  entry record;
  anchor jsonb;
  parent_id text;
  parent jsonb;
  marker jsonb;
  revision jsonb;
  expected_witness jsonb;
BEGIN
  outcome := protected_contract_test.validate_shared_transition(before_data, after_data);
  IF outcome IS DISTINCT FROM 'ok' THEN RETURN outcome; END IF;

  -- Reuse C2b1 for each snapshot independently, not across the transition:
  -- its live-only transition intentionally disallows all observation removal.
  FOR phase IN 1..2 LOOP
    snapshot := CASE WHEN phase = 1 THEN before_data ELSE after_data END;
    outcome := protected_contract_test.validate_extraction_transition(snapshot, snapshot);
    IF outcome IS DISTINCT FROM 'ok' THEN RETURN outcome; END IF;
    ledger := coalesce(snapshot -> 'retiredExtractionIds', '{}'::jsonb);
    IF jsonb_typeof(ledger) IS DISTINCT FROM 'object' THEN
      RETURN 'invalid_retirement_ledger';
    END IF;
    SELECT coalesce(jsonb_object_agg(value ->> 'id', value), '{}'::jsonb)
      INTO live_records
      FROM jsonb_array_elements(coalesce(snapshot -> 'extractionRecords','[]'::jsonb));
    FOR entry IN SELECT key,value FROM jsonb_each(ledger) LOOP
      IF btrim(entry.key, trim_chars) = ''
         OR jsonb_typeof(entry.value) IS DISTINCT FROM 'object' THEN
        RETURN 'invalid_retirement_ledger';
      END IF;
      IF (SELECT count(*) FROM jsonb_object_keys(entry.value)) <> 3
         OR jsonb_typeof(entry.value -> 'logId') IS DISTINCT FROM 'string'
         OR jsonb_typeof(entry.value -> 'deletedAt') IS DISTINCT FROM 'number'
         OR btrim(entry.value ->> 'logId', trim_chars) = ''
         OR (entry.value -> 'logId') = to_jsonb(entry.key) THEN
        RETURN 'invalid_retirement_ledger';
      END IF;
      anchor := entry.value -> 'cupAnchor';
      IF jsonb_typeof(anchor) IS DISTINCT FROM 'object'
         OR jsonb_typeof(anchor -> 'createdAt') IS DISTINCT FROM 'number'
         OR jsonb_typeof(anchor -> 'startedAt') IS DISTINCT FROM 'number' THEN
        RETURN 'invalid_retirement_ledger';
      END IF;
      marker := (snapshot -> 'deleted') -> (entry.value ->> 'logId');
      IF marker IS NULL THEN RETURN 'invalid_retirement_ledger'; END IF;
      IF abs((anchor -> 'createdAt')::numeric) > max_number
         OR abs((anchor -> 'startedAt')::numeric) > max_number
         OR abs((entry.value -> 'deletedAt')::numeric) > max_number
         OR (entry.value -> 'deletedAt')::numeric > marker::numeric THEN
        RETURN 'invalid_retirement_ledger';
      END IF;
      IF live_records ? entry.key THEN RETURN 'live_retired_extraction'; END IF;
    END LOOP;
    IF phase = 1 THEN
      before_ledger := ledger;
      before_records := live_records;
      SELECT coalesce(jsonb_object_agg(value ->> 'id', value), '{}'::jsonb)
        INTO before_parents FROM jsonb_array_elements(snapshot -> 'logs');
    ELSE
      after_ledger := ledger;
      after_records := live_records;
    END IF;
  END LOOP;

  IF (before_data ? 'retiredExtractionIds') AND NOT (after_data ? 'retiredExtractionIds') THEN
    RETURN 'retirement_ledger_removed';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_each(before_ledger) AS old
             WHERE NOT (after_ledger ? old.key)) THEN
    RETURN 'retirement_entry_removed';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_each(before_ledger) AS old
             WHERE (after_ledger -> old.key) IS DISTINCT FROM old.value) THEN
    RETURN 'retirement_entry_changed';
  END IF;
  IF (before_data ? 'extractionRecords') AND NOT (after_data ? 'extractionRecords') THEN
    RETURN 'extraction_collection_removed';
  END IF;
  FOR entry IN SELECT key,value FROM jsonb_each(before_records) LOOP
    IF after_records ? entry.key THEN
      IF (after_records -> entry.key) IS DISTINCT FROM entry.value THEN
        RETURN 'immutable_extraction_changed';
      END IF;
      CONTINUE;
    END IF;
    -- C2a and snapshot validation establish the previous live parent,
    -- a matching anchor, and the absence of a live parent with this marker.
    parent_id := entry.value ->> 'logId';
    parent := before_parents -> parent_id;
    marker := (after_data -> 'deleted') -> parent_id;
    IF parent IS NULL OR marker IS NULL OR (before_data -> 'deleted') ? parent_id THEN
      RETURN 'extraction_removed_without_parent_retirement';
    END IF;
    revision := coalesce(parent -> 'updatedAt', '0'::jsonb);
    IF jsonb_typeof(revision) IS DISTINCT FROM 'number' THEN RETURN 'invalid_parent_revision'; END IF;
    IF abs(revision::numeric) > max_number THEN RETURN 'invalid_parent_revision'; END IF;
    IF marker::numeric < revision::numeric THEN RETURN 'stale_parent_retirement'; END IF;
    IF NOT (after_ledger ? entry.key) THEN RETURN 'missing_observation_retirement'; END IF;
    expected_witness := jsonb_build_object('logId',parent_id,
      'cupAnchor',entry.value -> 'cupAnchor','deletedAt',marker);
    IF (after_ledger -> entry.key) IS DISTINCT FROM expected_witness THEN
      RETURN 'retirement_witness_mismatch';
    END IF;
  END LOOP;
  -- New ledger entries cannot be pre-seeded or invented for unrelated IDs.
  IF EXISTS (SELECT 1 FROM jsonb_each(after_ledger) AS retired
             WHERE NOT (before_ledger ? retired.key)
               AND (NOT (before_records ? retired.key) OR after_records ? retired.key)) THEN
    RETURN 'fabricated_observation_retirement';
  END IF;
  RETURN 'ok';
END;
$validator$;
REVOKE ALL ON FUNCTION protected_contract_test.validate_retirement_transition(jsonb,jsonb)
 FROM PUBLIC, anon, authenticated, service_role;
