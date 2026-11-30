-- Disposable local roles/table for the PostgREST integration test only.
-- This file is never applied to the user's Supabase project.
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE authenticator LOGIN NOINHERIT PASSWORD 'ci-only-authenticator-password';
GRANT anon, authenticated TO authenticator;

GRANT USAGE ON SCHEMA public TO anon, authenticated, authenticator;

CREATE TABLE public.sync (
  id text PRIMARY KEY,
  data jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.sync ENABLE ROW LEVEL SECURITY;
CREATE POLICY sync_by_code ON public.sync
  FOR ALL TO anon, authenticated
  USING (
    id = COALESCE(current_setting('request.headers', true)::jsonb ->> 'x-sync-code', '')
  )
  WITH CHECK (
    id = COALESCE(current_setting('request.headers', true)::jsonb ->> 'x-sync-code', '')
  );

GRANT SELECT, INSERT, UPDATE ON public.sync TO anon, authenticated;
