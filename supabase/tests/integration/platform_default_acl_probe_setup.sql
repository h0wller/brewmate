-- Disposable PostgreSQL 17 model only. Never run against Supabase production.
-- This models the platform role's observed public-schema defaults, not the
-- internal Supabase extension installer or its automation lifecycle.

CREATE ROLE supabase_admin
  LOGIN SUPERUSER PASSWORD 'ci-only-platform-admin-password';

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public
  GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public
  GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public
  GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;

-- A private schema and forced-RLS table act as a stand-in for sensitive
-- platform/application data that API roles must not read directly.
CREATE SCHEMA platform_private AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA platform_private
  FROM PUBLIC, anon, authenticated, service_role, authenticator;

CREATE TABLE platform_private.secrets (
  id integer PRIMARY KEY,
  secret text NOT NULL
);
INSERT INTO platform_private.secrets (id, secret)
VALUES (1, 'platform-private-sentinel');
ALTER TABLE platform_private.secrets ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_private.secrets FORCE ROW LEVEL SECURITY;
CREATE POLICY postgres_only_secret ON platform_private.secrets
  FOR SELECT TO postgres USING (true);
REVOKE ALL ON TABLE platform_private.secrets
  FROM PUBLIC, anon, authenticated, service_role, authenticator;

-- A separate schema stands in for an extension installed outside public.
-- It is intentionally not exposed to PostgREST and not granted to API roles.
CREATE SCHEMA extensions AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA extensions
  FROM PUBLIC, anon, authenticated, service_role, authenticator;
