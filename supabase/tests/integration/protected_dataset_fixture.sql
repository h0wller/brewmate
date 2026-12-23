-- C1 (#146/#158): disposable-only protected dataset provisioning and fence.
--
-- This is a test fixture, NOT a deployable migration. It is applied only by
-- supabase/tests/integration/run_postgrest_integration.sh to a disposable
-- PostgreSQL container. Never apply it to Supabase or production.
--
-- C1 intentionally has no writable client path. The trusted owner provisions
-- the initial rows with direct SQL; anon receives only row-code scoped SELECT.
-- authenticated and service_role receive no table privileges. C2 must add the
-- validator and CAS before any client write is granted.
--
-- The x-protected-code header scopes a read row; it is not authentication.
-- Knowledge of the code is the same cooperative boundary as v1 x-sync-code.

BEGIN;

CREATE TABLE public.protected_dataset (
  code text PRIMARY KEY,
  generation integer NOT NULL CHECK (generation >= 1),
  data jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT protected_dataset_code_length CHECK (length(code) BETWEEN 1 AND 128),
  CONSTRAINT protected_dataset_updated_at_finite
    CHECK (updated_at > '-infinity'::timestamptz AND updated_at < 'infinity'::timestamptz)
);

-- Server-owned generation: trusted provisioning starts at generation 1, and a
-- trusted UPDATE must advance by exactly one. Rejecting same/lower/skipped
-- values makes a downgrade impossible even on the trusted SQL path. C2 will
-- add the client validator and CAS on top of this invariant.
CREATE FUNCTION public.protected_dataset_generation_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.generation IS DISTINCT FROM 1 THEN
      RAISE EXCEPTION 'PROTECTED_GENERATION_INVALID: trusted provisioning must start at generation 1'
        USING ERRCODE = 'P0001';
    END IF;
    NEW.updated_at := clock_timestamp();
    RETURN NEW;
  END IF;

  IF NEW.generation IS DISTINCT FROM OLD.generation + 1 THEN
    RAISE EXCEPTION 'PROTECTED_GENERATION_NOT_ADVANCED: protected generation must advance by exactly one'
      USING ERRCODE = 'P0001';
  END IF;

  BEGIN
    IF OLD.updated_at >= clock_timestamp() THEN
      NEW.updated_at := OLD.updated_at + interval '1 microsecond';
    ELSE
      NEW.updated_at := clock_timestamp();
    END IF;
  EXCEPTION WHEN datetime_field_overflow THEN
    RAISE EXCEPTION 'PROTECTED_GENERATION_OVERFLOW: protected updated_at cannot be advanced'
      USING ERRCODE = 'P0001';
  END;

  RETURN NEW;
END;
$function$;

CREATE TRIGGER protected_dataset_generation_guard
BEFORE INSERT OR UPDATE ON public.protected_dataset
FOR EACH ROW
EXECUTE FUNCTION public.protected_dataset_generation_guard();

ALTER TABLE public.protected_dataset ENABLE ROW LEVEL SECURITY;

-- Read scope only. There is deliberately no INSERT/UPDATE/DELETE policy.
CREATE POLICY protected_dataset_select_by_code ON public.protected_dataset
  FOR SELECT TO anon
  USING (
    code = COALESCE(
      (SELECT current_setting('request.headers', true)::jsonb ->> 'x-protected-code'),
      ''
    )
  );

-- The checked-in application-owner defaults grant service_role ALL on new
-- public tables (and no longer grant anon/authenticated after #81). Revoke
-- everything here, including service_role, so this fixture cannot silently
-- extend the trusted platform principal. Then grant only the read scope.
REVOKE ALL PRIVILEGES ON TABLE public.protected_dataset
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.protected_dataset TO anon;

-- The trigger function must not become an RPC endpoint.
REVOKE ALL PRIVILEGES ON FUNCTION public.protected_dataset_generation_guard()
  FROM PUBLIC, anon, authenticated, service_role;

-- Trusted initial provisioning: direct owner SQL only. Both rows start at
-- generation 1; the trigger owns updated_at.
INSERT INTO public.protected_dataset (code, generation, data)
VALUES
  ('QA-PROTECTED-DATASET', 1, '{"schema":"protected-v1","sentinel":"alpha"}'::jsonb),
  ('QA-PROTECTED-OTHER', 1, '{"schema":"protected-v1","sentinel":"beta"}'::jsonb);

COMMIT;
