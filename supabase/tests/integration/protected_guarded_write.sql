-- C2c1 (#179): owner-only disposable guarded CAS write.
-- Load within protected_contract_test's rollback-only transaction.
-- NOT an API, authorization mechanism or deployable migration. A returned
-- 'ok' means the statement succeeded inside its transaction, not that the
-- enclosing transaction has durably committed.
CREATE FUNCTION protected_contract_test.guarded_protected_write(
  p_code text, p_contract_version integer, p_expected_generation integer,
  p_expected_updated_at timestamptz, p_data jsonb
) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = pg_catalog
AS $function$
DECLARE
  locked_row public.protected_dataset%ROWTYPE;
  outcome text;
BEGIN
  -- Contract negotiation is not authentication. No API role can invoke this.
  IF p_contract_version IS DISTINCT FROM 1 THEN
    RETURN 'unsupported_contract';
  END IF;
  IF p_code IS NULL OR length(p_code) NOT BETWEEN 1 AND 128
     OR p_expected_generation IS NULL OR p_expected_generation < 1
     OR p_expected_updated_at IS NULL OR NOT isfinite(p_expected_updated_at) THEN
    RETURN 'invalid_token';
  END IF;

  -- Lock before validating against current state. At READ COMMITTED, a
  -- competing writer's committed version is returned after waiting.
  -- Serialization errors at stronger isolation levels are not swallowed.
  SELECT d.* INTO locked_row
  FROM public.protected_dataset AS d
  WHERE d.code = p_code
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;
  IF locked_row.generation IS DISTINCT FROM p_expected_generation
     OR locked_row.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RETURN 'conflict';
  END IF;
  IF locked_row.generation = 2147483647 THEN
    RETURN 'generation_exhausted';
  END IF;

  -- Fresh CAS proves the revision, not the safety of the requested intent.
  -- Reuse the full experimental shared-ID and extraction transition checks.
  outcome := protected_contract_test.validate_retirement_transition(locked_row.data,p_data);
  IF outcome IS DISTINCT FROM 'ok' THEN
    RETURN outcome;
  END IF;

  -- Never insert/upsert, never accept a caller-selected next generation or
  -- updated_at. The existing C1 trigger owns the monotonic timestamp.
  UPDATE public.protected_dataset AS d
  SET data = p_data, generation = locked_row.generation + 1
  WHERE d.code = p_code AND d.generation = locked_row.generation
    AND d.updated_at = locked_row.updated_at;
  IF NOT FOUND THEN
    RETURN 'conflict';
  END IF;
  RETURN 'ok';
END;
$function$;
REVOKE ALL ON FUNCTION protected_contract_test.guarded_protected_write(text,integer,integer,timestamptz,jsonb)
 FROM PUBLIC, anon, authenticated, service_role;
