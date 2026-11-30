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
  BEFORE UPDATE ON public.sync_auth_probe
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_sync_cas_write();
