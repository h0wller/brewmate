-- Reconstructed from the live Supabase catalog for migration version
-- 20261123213157 (sync_rls_by_code). The checked-in migration history had
-- this version recorded, but its source file was missing from the repository.
--
-- Verified live state (2026-11-30):
--   public.sync(id text PK, data jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())
--   RLS enabled, one permissive ALL policy for anon bound to x-sync-code.
--   ALL table privileges granted to anon, authenticated and service_role.
--
-- This migration restores the source-of-truth baseline. On the existing
-- Supabase project this version is already recorded and will not be replayed.

CREATE TABLE public.sync (
  id text PRIMARY KEY,
  data jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.sync ENABLE ROW LEVEL SECURITY;

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

CREATE POLICY sync_by_code ON public.sync
  FOR ALL TO anon
  USING (
    id = COALESCE(current_setting('request.headers', true)::jsonb ->> 'x-sync-code', '')
  )
  WITH CHECK (
    id = COALESCE(current_setting('request.headers', true)::jsonb ->> 'x-sync-code', '')
  );

GRANT ALL PRIVILEGES ON TABLE public.sync TO anon, authenticated, service_role;
