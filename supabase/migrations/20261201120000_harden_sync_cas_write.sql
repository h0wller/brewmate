-- Harden the Data API write boundary for public.sync on top of the CAS barrier
-- (20261130165000) and the least-privilege ACL (20261130192000).
--
-- Goals:
--   * treat any PostgREST request context as untrusted, whatever database role
--     it runs as (no role blacklist, no fail-open);
--   * keep direct SQL maintenance trusted, but bounded by the CHECK constraint;
--   * make the server own updated_at: clients cannot poison it with infinity,
--     -infinity, a stale value or a far-future timestamp;
--   * keep the version strictly increasing so a CAS token is consumed once.
--
-- Rollback:
--   DROP TRIGGER IF EXISTS sync_enforce_cas_write ON public.sync;
--   ALTER TABLE public.sync DROP CONSTRAINT IF EXISTS sync_updated_at_finite;
--   then re-apply 20261130165000_enforce_sync_cas_write.sql.
--
-- This migration never touches ACLs, RLS policies or production data.

BEGIN;

DO $guard$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.sync
    WHERE updated_at = 'infinity'::timestamptz OR updated_at = '-infinity'::timestamptz
  ) THEN
    RAISE EXCEPTION
      'public.sync contains a non-finite updated_at; repair the row before applying this migration';
  END IF;
END;
$guard$;

-- Guarded so the migration can be re-applied safely after a partial failure.
-- Idempotency is checked by constraint definition, not only by name, so a stale
-- or differently-defined object cannot pass as the finite-version constraint.
DO $constraint$
DECLARE
  existing_def text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO existing_def
  FROM pg_constraint
  WHERE conrelid = 'public.sync'::regclass
    AND conname = 'sync_updated_at_finite';

  IF existing_def IS NULL THEN
    ALTER TABLE public.sync
      ADD CONSTRAINT sync_updated_at_finite
      CHECK (updated_at > '-infinity'::timestamptz AND updated_at < 'infinity'::timestamptz);
  ELSIF existing_def <> 'CHECK ((updated_at > ''-infinity''::timestamptz) AND (updated_at < ''infinity''::timestamptz))' THEN
    RAISE EXCEPTION 'sync_updated_at_finite has an unexpected definition; repair it manually';
  END IF;
END;
$constraint$;

CREATE OR REPLACE FUNCTION public.enforce_sync_cas_write()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
DECLARE
  request_method_raw text := current_setting('request.method', true);
  request_path text := current_setting('request.path', true);
  request_headers_text text := current_setting('request.headers', true);
  request_method text := upper(COALESCE(request_method_raw, ''));
  request_headers jsonb;
  expected_version text;
  expected_timestamp timestamptz;
  next_updated_at timestamptz;
BEGIN
  -- Trusted direct SQL context: PostgreSQL migrations, maintenance tasks and
  -- server-side backends do not carry PostgREST request GUCs. Trust is based
  -- solely on the complete absence of every Data API GUC, never on the role
  -- name. Custom request GUCs revert to '' after RESET in the same session,
  -- so NULL and '' are both treated as absent. Any present Data API GUC means
  -- the request is untrusted, even if other GUCs are absent.
  IF COALESCE(request_method_raw, '') = ''
     AND COALESCE(request_path, '') = ''
     AND COALESCE(request_headers_text, '') = '' THEN
    RETURN NEW;
  END IF;

  -- Data API INSERT: the client never owns the row version.
  IF TG_OP = 'INSERT' THEN
    NEW.updated_at := clock_timestamp();
    RETURN NEW;
  END IF;

  BEGIN
    request_headers := COALESCE(NULLIF(request_headers_text, ''), '{}')::jsonb;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'SYNC_CAS_HEADERS_INVALID: the sync request headers are invalid'
      USING ERRCODE = 'P0001';
  END;

  -- The old supabase-js upsert uses POST. A first-time INSERT does not fire
  -- the UPDATE path, but the ON CONFLICT DO UPDATE path does.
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

  -- The server owns the row version. Ignore the client's candidate value and
  -- keep the version strictly increasing so a valid token is consumed once.
  -- A row whose updated_at is already in the future (clock skew or a legacy
  -- far-future value) advances by one microsecond instead of being reset, so
  -- monotonicity is preserved; overflow is reported as SYNC_CAS_VERSION_OVERFLOW.
  -- Guard the increment against timestamptz overflow.
  BEGIN
    IF OLD.updated_at >= clock_timestamp() THEN
      next_updated_at := OLD.updated_at + interval '1 microsecond';
    ELSE
      next_updated_at := clock_timestamp();
    END IF;
  EXCEPTION WHEN datetime_field_overflow THEN
    RAISE EXCEPTION 'SYNC_CAS_VERSION_OVERFLOW: the sync version cannot be advanced'
      USING ERRCODE = 'P0001';
  END;

  NEW.updated_at := next_updated_at;

  -- Defensive invariant retained from the first CAS migration. Server-side
  -- assignment above guarantees it; a failure here means a code regression.
  IF NEW.updated_at IS NULL OR NEW.updated_at <= OLD.updated_at THEN
    RAISE EXCEPTION 'SYNC_CAS_VERSION_NOT_ADVANCED: a successful sync must advance updated_at'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS sync_enforce_cas_write ON public.sync;
CREATE TRIGGER sync_enforce_cas_write
BEFORE INSERT OR UPDATE ON public.sync
FOR EACH ROW
EXECUTE FUNCTION public.enforce_sync_cas_write();

COMMIT;
