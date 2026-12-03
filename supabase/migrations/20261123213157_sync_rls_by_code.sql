-- Reconstructed from the live Supabase catalog for migration version
-- 20261123213157 (sync_rls_by_code). The checked-in migration history had
-- this version recorded, but its source file was missing from the repository.
--
-- IMPORTANT: this file is a reconstruction, not the original source. It must
-- not be treated as a byte-for-byte record of the applied migration.
--
-- Verified live state (2026-11-30):
--   public.sync(id text PK, data jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())
--   RLS enabled, one permissive ALL policy for anon bound to x-sync-code.
--   ALL table privileges granted to anon, authenticated and service_role.
--
-- Known intentional differences from the live catalog:
--   * Live default privileges for objects owned by the application migration
--     owner (postgres) grant ALL to anon/authenticated; this reconstruction
--     omits them because they are revoked by 20261130192000. See #81.
--   * This file casts request.headers through jsonb directly (jsonb ->>),
--     matching the live catalog. No ::json intermediate type is used.
--   * The live row count was 1 at audit time; no seed data is included here.
--
-- Replay behaviour:
--   * Fresh database: applying this file creates the baseline table, policy and
--     grants. All later migrations depend on it.
--   * Existing Supabase project: this version is already recorded in
--     supabase_migrations.schema_migrations and will NOT be replayed. The
--     later migrations are idempotent-ish (CREATE OR REPLACE, DROP IF EXISTS),
--     but this baseline must not be re-applied to a populated project.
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
