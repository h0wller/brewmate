-- Additive pilot upgrade, only in the isolated room project after deployment-storage.sql.
BEGIN;
CREATE TABLE bm_cupping_v1.hosts (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);
ALTER TABLE bm_cupping_v1.hosts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON bm_cupping_v1.hosts FROM PUBLIC, anon, authenticated;

-- Preserve the existing RPC signature, grants and single capacity lock. Only the
-- trusted room service can send a verified subject instead of a one-use digest.
CREATE OR REPLACE FUNCTION public.bm_cupping_v1_create(p_id text, p_state jsonb, p_grant_digest text, p_token text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  account boolean := p_grant_digest LIKE 'host:%';
  valid_until timestamptz;
BEGIN
  IF NOT coalesce(bm_cupping_v1.authorized(p_token), false) THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(284, 138);
  IF account THEN
    SELECT expires_at INTO valid_until FROM bm_cupping_v1.hosts
      WHERE user_id = substring(p_grant_digest FROM 6)::uuid AND revoked_at IS NULL
      FOR UPDATE;
    IF NOT FOUND OR valid_until <= clock_timestamp() THEN
      RAISE EXCEPTION 'host-not-allowed' USING ERRCODE='PT403';
    END IF;
  END IF;
  DELETE FROM bm_cupping_v1.rooms WHERE expires_at <= statement_timestamp();
  DELETE FROM bm_cupping_v1.organizers WHERE expires_at <= statement_timestamp();
  -- At most six unfinished rooms; completed/cancelled reports remain readable
  -- until their existing TTL, with an independent absolute ceiling.
  IF (SELECT count(*) FROM bm_cupping_v1.rooms) >= 24 OR
     (SELECT count(*) FROM bm_cupping_v1.rooms
       WHERE state->'revealed' IS DISTINCT FROM 'true'::jsonb
         AND state->'cancelled' IS DISTINCT FROM 'true'::jsonb) >= 6 THEN RETURN false; END IF;
  IF EXISTS (SELECT 1 FROM bm_cupping_v1.rooms WHERE id=p_id) THEN RETURN false; END IF;
  IF NOT coalesce(account,false) THEN
    DELETE FROM bm_cupping_v1.organizers WHERE digest=p_grant_digest AND expires_at > clock_timestamp();
    IF NOT FOUND THEN RETURN false; END IF;
  END IF;
  INSERT INTO bm_cupping_v1.rooms(id,state) VALUES(p_id,p_state);
  RETURN true;
END
$$;
COMMIT;
