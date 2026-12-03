-- Test-only table to exercise the authenticated role.
-- The live public.sync policy is intentionally anon-only; do not broaden it.
CREATE TABLE public.sync_auth_probe (
  id text PRIMARY KEY,
  data jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.sync_auth_probe ENABLE ROW LEVEL SECURITY;
CREATE POLICY sync_auth_probe_by_code ON public.sync_auth_probe
  FOR ALL TO authenticated
  USING (
    id = COALESCE(current_setting('request.headers', true)::jsonb ->> 'x-sync-code', '')
  )
  WITH CHECK (
    id = COALESCE(current_setting('request.headers', true)::jsonb ->> 'x-sync-code', '')
  );

GRANT ALL PRIVILEGES ON TABLE public.sync_auth_probe TO authenticated;
CREATE TRIGGER sync_auth_probe_guard
  BEFORE INSERT OR UPDATE ON public.sync_auth_probe
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_sync_cas_write();

-- Test-only probe: record the PostgREST request GUCs that the hardening gate
-- relies on. This proves the gate sees a real Data API context, not a guess.
CREATE TABLE public.sync_context_probe (
  id text PRIMARY KEY,
  method text,
  path text,
  jwt_claims text,
  headers text
);

ALTER TABLE public.sync_context_probe ENABLE ROW LEVEL SECURITY;
CREATE POLICY sync_context_probe_by_code ON public.sync_context_probe
  FOR ALL TO anon
  USING (true)
  WITH CHECK (true);

GRANT SELECT, INSERT ON TABLE public.sync_context_probe TO anon;

CREATE FUNCTION public.sync_context_probe_capture()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  NEW.method := current_setting('request.method', true);
  NEW.path := current_setting('request.path', true);
  NEW.jwt_claims := current_setting('request.jwt.claims', true);
  NEW.headers := current_setting('request.headers', true);
  RETURN NEW;
END;
$function$;

CREATE TRIGGER sync_context_probe_capture_trigger
  BEFORE INSERT ON public.sync_context_probe
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_context_probe_capture();
