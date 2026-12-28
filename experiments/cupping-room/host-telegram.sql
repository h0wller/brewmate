-- Additive, isolated room project only, after host-self-service.sql. No Auth
-- configuration changes. google_subject now holds the self-service subject key:
-- a bare Google subject, or 'telegram:' + the opaque OIDC `sub` of issuer
-- https://oauth.telegram.org (never the numeric Telegram user id).
-- Enable CUPPING_HOST_TELEGRAM_ENABLED only after this upgrade.
BEGIN;
ALTER TABLE bm_cupping_v1.hosts DROP CONSTRAINT host_grant_origin,
  ADD CONSTRAINT host_grant_origin CHECK (
    (grant_origin = 'manual' AND google_subject IS NULL) OR
    (grant_origin = 'google-self' AND google_subject IS NOT NULL AND google_subject ~ '^[A-Za-z0-9._~-]{1,255}$') OR
    (grant_origin = 'telegram-self' AND google_subject IS NOT NULL AND google_subject ~ '^telegram:[A-Za-z0-9._~-]{1,255}$')
  );
CREATE OR REPLACE FUNCTION bm_cupping_v1.remember_host_google_revocation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF OLD.grant_origin IN ('google-self','telegram-self') AND
    (OLD.revoked_at IS NOT NULL OR OLD.expires_at <= clock_timestamp()) THEN
    INSERT INTO bm_cupping_v1.host_google_revocations(subject_digest)
    VALUES(pg_catalog.sha256(pg_catalog.convert_to(OLD.google_subject,'UTF8')))
    ON CONFLICT DO NOTHING;
  END IF;
  IF TG_OP='UPDATE' THEN
    IF NEW.grant_origin IN ('google-self','telegram-self') AND
      (NEW.revoked_at IS NOT NULL OR NEW.expires_at <= clock_timestamp()) THEN
      INSERT INTO bm_cupping_v1.host_google_revocations(subject_digest)
      VALUES(pg_catalog.sha256(pg_catalog.convert_to(NEW.google_subject,'UTF8')))
      ON CONFLICT DO NOTHING;
    END IF;
    RETURN NEW;
  END IF;
  RETURN OLD;
END $$;
CREATE OR REPLACE FUNCTION public.bm_cupping_v1_create(p_id text, p_state jsonb, p_grant_digest text, p_token text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  google_request boolean := coalesce(p_grant_digest LIKE 'host-google:%',false);
  telegram_request boolean := coalesce(p_grant_digest LIKE 'host-telegram:%',false);
  self_request boolean := google_request OR telegram_request;
  account boolean := self_request OR coalesce(p_grant_digest LIKE 'host:%',false);
  owner_id uuid;
  subject text;
  grant_row bm_cupping_v1.hosts%ROWTYPE;
  new_grant boolean := false;
  self_host boolean := false;
BEGIN
  IF NOT coalesce(bm_cupping_v1.authorized(p_token), false) THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(284, 138);
  IF account THEN
    IF self_request THEN
      IF p_grant_digest !~ '^host-(google|telegram):[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}:[A-Za-z0-9._~-]{1,255}$' THEN
        RAISE EXCEPTION 'host-not-allowed' USING ERRCODE='PT403';
      END IF;
      owner_id := split_part(p_grant_digest, ':', 2)::uuid;
      -- ':' cannot occur in a Google subject, so the two namespaces never collide.
      subject := CASE WHEN telegram_request THEN 'telegram:' ELSE '' END || split_part(p_grant_digest, ':', 3);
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
      self_host := grant_row.grant_origin IN ('google-self','telegram-self');
      -- Old host:<uuid> proof cannot authorize a persisted self-service grant.
      -- Therefore turning OFF the server feature immediately stops new rooms.
      IF self_host AND (NOT self_request OR grant_row.google_subject IS DISTINCT FROM subject) THEN
        RAISE EXCEPTION 'host-not-allowed' USING ERRCODE='PT403';
      END IF;
    ELSE
      IF NOT self_request OR EXISTS (SELECT 1 FROM bm_cupping_v1.hosts WHERE google_subject=subject) THEN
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
    VALUES(owner_id,'infinity'::timestamptz,CASE WHEN telegram_request THEN 'telegram-self' ELSE 'google-self' END,subject);
  END IF;
  INSERT INTO bm_cupping_v1.rooms(id,state,host_user_id,host_google_subject)
  VALUES(p_id,p_state,owner_id,CASE WHEN self_host THEN subject END);
  RETURN true;
END
$$;
COMMIT;
