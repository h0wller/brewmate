-- Enforce the compare-and-swap protocol at the Data API boundary.
--
-- Rollout order:
-- 1. Deploy a client that uses conditional PATCH + x-sync-expected-updated-at.
-- 2. Apply this migration. Older clients that still POST an upsert will receive
--    SYNC_CLIENT_UPGRADE_REQUIRED and must reload the application.
--
-- This does not change the existing x-sync-code RLS policy or table grants.
-- The trigger is SECURITY INVOKER (the default) and only validates Data API
-- writes made as anon/authenticated. Trusted database maintenance roles pass.

CREATE OR REPLACE FUNCTION public.enforce_sync_cas_write()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
DECLARE
  request_method text := upper(COALESCE(current_setting('request.method', true), ''));
  request_headers jsonb;
  expected_version text;
  expected_timestamp timestamptz;
BEGIN
  -- PostgREST switches to the request's database role. Do not block trusted
  -- SQL maintenance or server-side service_role operations.
  IF current_user NOT IN ('anon', 'authenticated') THEN
    RETURN NEW;
  END IF;

  BEGIN
    request_headers := COALESCE(
      NULLIF(current_setting('request.headers', true), ''),
      '{}'
    )::jsonb;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'SYNC_CAS_HEADERS_INVALID: the sync request headers are invalid'
      USING ERRCODE = 'P0001';
  END;

  -- The old supabase-js upsert uses POST. A first-time INSERT does not fire
  -- this UPDATE trigger, but the ON CONFLICT DO UPDATE path does.
  IF request_method = 'POST' THEN
    RAISE EXCEPTION 'SYNC_CLIENT_UPGRADE_REQUIRED: reload BrewMate before syncing'
      USING ERRCODE = 'P0001';
  END IF;

  IF request_method <> 'PATCH' THEN
    RAISE EXCEPTION 'SYNC_CAS_METHOD_REQUIRED: use conditional PATCH to update sync data'
      USING ERRCODE = 'P0001';
  END IF;

  expected_version := request_headers ->> 'x-sync-expected-updated-at';

  IF expected_version IS NULL OR expected_version = '' THEN
    RAISE EXCEPTION 'SYNC_CAS_TOKEN_REQUIRED: update BrewMate before syncing'
      USING ERRCODE = 'P0001';
  END IF;

  IF expected_version = '__NULL__' THEN
    -- Compatibility for installations with nullable legacy version columns.
    IF OLD.updated_at IS NOT NULL THEN
      RAISE EXCEPTION 'SYNC_CAS_CONFLICT: the sync version changed; reload and retry'
        USING ERRCODE = 'P0001';
    END IF;
  ELSE
    BEGIN
      -- Parse rather than compare strings: PostgREST's timestamp JSON
      -- representation need not equal PostgreSQL's timestamptz::text format.
      expected_timestamp := expected_version::timestamptz;
    EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN
      RAISE EXCEPTION 'SYNC_CAS_TOKEN_INVALID: the expected sync version is invalid'
        USING ERRCODE = 'P0001';
    END;

    IF expected_timestamp IS DISTINCT FROM OLD.updated_at THEN
      RAISE EXCEPTION 'SYNC_CAS_CONFLICT: the sync version changed; reload and retry'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  -- A valid token must be consumed exactly once. Otherwise a client could
  -- write without advancing the row version and let another stale writer pass.
  IF NEW.updated_at IS NULL
     OR (OLD.updated_at IS NOT NULL AND NEW.updated_at <= OLD.updated_at) THEN
    RAISE EXCEPTION 'SYNC_CAS_VERSION_NOT_ADVANCED: a successful sync must advance updated_at'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE TRIGGER sync_enforce_cas_write
BEFORE UPDATE ON public.sync
FOR EACH ROW
EXECUTE FUNCTION public.enforce_sync_cas_write();

-- Rollback (only after the client rollout has been deliberately reverted):
-- DROP TRIGGER IF EXISTS sync_enforce_cas_write ON public.sync;
-- DROP FUNCTION IF EXISTS public.enforce_sync_cas_write();
