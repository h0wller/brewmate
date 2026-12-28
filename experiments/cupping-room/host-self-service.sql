-- Additive, isolated-room project only, after host-accounts.sql. No Auth
-- configuration changes. Enable CUPPING_HOST_SELF_SERVICE_ENABLED on the
-- room service only after this upgrade and verified Google OAuth setup.
BEGIN;
ALTER TABLE bm_cupping_v1.hosts ADD COLUMN grant_origin text NOT NULL DEFAULT 'manual',
  ADD COLUMN google_subject text,
  ADD CONSTRAINT host_grant_origin CHECK (
    (grant_origin = 'manual' AND google_subject IS NULL) OR
    (grant_origin = 'google-self' AND google_subject IS NOT NULL AND google_subject ~ '^[A-Za-z0-9._~-]{1,255}$')
  ), ADD CONSTRAINT host_google_subject_unique UNIQUE (google_subject);
-- Minimal private witness survives Auth-user cascade deletion. Retain the
-- provider-subject digest until an operator explicitly removes the revocation.
-- No email, user UUID, raw provider subject, or public lookup is stored here.
CREATE TABLE bm_cupping_v1.host_google_revocations (
  subject_digest bytea PRIMARY KEY CHECK (octet_length(subject_digest)=32),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE bm_cupping_v1.host_google_revocations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON bm_cupping_v1.host_google_revocations FROM PUBLIC, anon, authenticated;
CREATE FUNCTION bm_cupping_v1.remember_host_google_revocation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF OLD.grant_origin='google-self' AND
    (OLD.revoked_at IS NOT NULL OR OLD.expires_at <= clock_timestamp()) THEN
    INSERT INTO bm_cupping_v1.host_google_revocations(subject_digest)
    VALUES(pg_catalog.sha256(pg_catalog.convert_to(OLD.google_subject,'UTF8')))
    ON CONFLICT DO NOTHING;
  END IF;
  IF TG_OP='UPDATE' THEN
    IF NEW.grant_origin='google-self' AND
      (NEW.revoked_at IS NOT NULL OR NEW.expires_at <= clock_timestamp()) THEN
      INSERT INTO bm_cupping_v1.host_google_revocations(subject_digest)
      VALUES(pg_catalog.sha256(pg_catalog.convert_to(NEW.google_subject,'UTF8')))
      ON CONFLICT DO NOTHING;
    END IF;
    RETURN NEW;
  END IF;
  RETURN OLD;
END $$;
REVOKE ALL ON FUNCTION bm_cupping_v1.remember_host_google_revocation() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER remember_host_google_revocation
AFTER UPDATE OR DELETE ON bm_cupping_v1.hosts
FOR EACH ROW EXECUTE FUNCTION bm_cupping_v1.remember_host_google_revocation();
-- Private ownership metadata survives account deletion and does not change or
-- travel in the opaque room state or invitations. Existing rows remain NULL.
ALTER TABLE bm_cupping_v1.rooms ADD COLUMN host_user_id uuid, ADD COLUMN host_google_subject text;

CREATE OR REPLACE FUNCTION public.bm_cupping_v1_create(p_id text, p_state jsonb, p_grant_digest text, p_token text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  google_request boolean := coalesce(p_grant_digest LIKE 'host-google:%',false);
  account boolean := google_request OR coalesce(p_grant_digest LIKE 'host:%',false);
  owner_id uuid;
  subject text;
  grant_row bm_cupping_v1.hosts%ROWTYPE;
  new_grant boolean := false;
  self_host boolean := false;
BEGIN
  IF NOT coalesce(bm_cupping_v1.authorized(p_token), false) THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(284, 138);
  IF account THEN
    IF google_request THEN
      IF p_grant_digest !~ '^host-google:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}:[A-Za-z0-9._~-]{1,255}$' THEN
        RAISE EXCEPTION 'host-not-allowed' USING ERRCODE='PT403';
      END IF;
      owner_id := split_part(p_grant_digest, ':', 2)::uuid;
      subject := split_part(p_grant_digest, ':', 3);
    ELSE
      IF p_grant_digest !~* '^host:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN
        RAISE EXCEPTION 'host-not-allowed' USING ERRCODE='PT403';
      END IF;
      owner_id := split_part(p_grant_digest, ':', 2)::uuid;
    END IF;
    SELECT * INTO grant_row FROM bm_cupping_v1.hosts WHERE user_id = owner_id FOR UPDATE;
    IF FOUND THEN
      IF grant_row.revoked_at IS NOT NULL OR grant_row.expires_at <= clock_timestamp() THEN
        RAISE EXCEPTION 'host-not-allowed' USING ERRCODE='PT403';
      END IF;
      self_host := grant_row.grant_origin = 'google-self';
      -- Old host:<uuid> proof cannot authorize a persisted self-service grant.
      -- Therefore turning OFF the server feature immediately stops new rooms.
      IF self_host AND (NOT google_request OR grant_row.google_subject IS DISTINCT FROM subject) THEN
        RAISE EXCEPTION 'host-not-allowed' USING ERRCODE='PT403';
      END IF;
    ELSE
      IF NOT google_request OR EXISTS (SELECT 1 FROM bm_cupping_v1.hosts WHERE google_subject=subject) THEN
        RAISE EXCEPTION 'host-not-allowed' USING ERRCODE='PT403';
      END IF;
      new_grant := true;
      self_host := true;
    END IF;
  END IF;
  IF self_host AND EXISTS (SELECT 1 FROM bm_cupping_v1.host_google_revocations
    WHERE subject_digest=pg_catalog.sha256(pg_catalog.convert_to(subject,'UTF8'))) THEN
    RAISE EXCEPTION 'host-not-allowed' USING ERRCODE='PT403';
  END IF;
  DELETE FROM bm_cupping_v1.rooms WHERE expires_at <= statement_timestamp();
  DELETE FROM bm_cupping_v1.organizers WHERE expires_at <= statement_timestamp();
  -- Existing total limits are unchanged: six unfinished, 24 retained.
  IF (SELECT count(*) FROM bm_cupping_v1.rooms) >= 24 OR
     (SELECT count(*) FROM bm_cupping_v1.rooms
       WHERE state->'revealed' IS DISTINCT FROM 'true'::jsonb
         AND state->'cancelled' IS DISTINCT FROM 'true'::jsonb) >= 6 THEN RETURN false; END IF;
  IF EXISTS (SELECT 1 FROM bm_cupping_v1.rooms WHERE id=p_id) THEN RETURN false; END IF;
  -- Conservative per-self-service host capacity; global limits remain even
  -- if accounts are deleted or recreated. Manual pilot access is unchanged.
  IF self_host AND (
    (SELECT count(*) FROM bm_cupping_v1.rooms WHERE host_user_id=owner_id OR host_google_subject=subject) >= 6 OR
    (SELECT count(*) FROM bm_cupping_v1.rooms WHERE (host_user_id=owner_id OR host_google_subject=subject)
      AND state->'revealed' IS DISTINCT FROM 'true'::jsonb AND state->'cancelled' IS DISTINCT FROM 'true'::jsonb) >= 2
  ) THEN RETURN false; END IF;
  IF NOT account THEN
    DELETE FROM bm_cupping_v1.organizers WHERE digest=p_grant_digest AND expires_at > clock_timestamp();
    IF NOT FOUND THEN RETURN false; END IF;
  END IF;
  -- Grant is created only after all capacity/collision checks and in the same
  -- transaction as the room insert. A failed insert rolls back both.
  -- Each subsequent create still requires fresh verified Google identity;
  -- revocation, explicit expiry, or server feature OFF prevents new creates.
  IF new_grant THEN
    INSERT INTO bm_cupping_v1.hosts(user_id,expires_at,grant_origin,google_subject)
    VALUES(owner_id,'infinity'::timestamptz,'google-self',subject);
  END IF;
  INSERT INTO bm_cupping_v1.rooms(id,state,host_user_id,host_google_subject)
  VALUES(p_id,p_state,owner_id,CASE WHEN self_host THEN subject END);
  RETURN true;
END
$$;
COMMIT;
