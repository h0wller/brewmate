-- Apply only to the explicitly selected, separate room project.
-- Populate access and organizers out of band with SHA-256 digests, never raw values.
CREATE SCHEMA bm_cupping_v1;
REVOKE ALL ON SCHEMA bm_cupping_v1 FROM PUBLIC, anon, authenticated;

CREATE TABLE bm_cupping_v1.access (digest text PRIMARY KEY CHECK (digest ~ '^[0-9a-f]{64}$'));
CREATE TABLE bm_cupping_v1.organizers (
  digest text PRIMARY KEY CHECK (digest ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL
);
CREATE TABLE bm_cupping_v1.rooms (
  id text PRIMARY KEY CHECK (id ~ '^[0-9a-f]{32}$'),
  expires_at timestamptz NOT NULL DEFAULT (statement_timestamp() + interval '4 hours'),
  version int NOT NULL DEFAULT 0,
  state jsonb NOT NULL CHECK (jsonb_typeof(state) = 'object' AND octet_length(state::text) <= 262144)
);
REVOKE ALL ON ALL TABLES IN SCHEMA bm_cupping_v1 FROM PUBLIC, anon, authenticated;
ALTER TABLE bm_cupping_v1.access ENABLE ROW LEVEL SECURITY;
ALTER TABLE bm_cupping_v1.organizers ENABLE ROW LEVEL SECURITY;
ALTER TABLE bm_cupping_v1.rooms ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION bm_cupping_v1.authorized(p_token text) RETURNS boolean
LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
 SELECT p_token ~ '^[0-9a-f]{64}$' AND EXISTS (
   SELECT 1 FROM bm_cupping_v1.access WHERE digest = encode(sha256(convert_to(p_token,'UTF8')),'hex')
 );
$$;
REVOKE ALL ON FUNCTION bm_cupping_v1.authorized(text) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.bm_cupping_v1_create(p_id text, p_state jsonb, p_grant_digest text, p_token text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 IF NOT coalesce(bm_cupping_v1.authorized(p_token), false) THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(284, 138);
 DELETE FROM bm_cupping_v1.rooms WHERE expires_at <= statement_timestamp();
 DELETE FROM bm_cupping_v1.organizers WHERE expires_at <= statement_timestamp();
 -- At most six unfinished rooms; completed/cancelled reports remain readable
  -- until their existing TTL, with an independent absolute ceiling.
  IF (SELECT count(*) FROM bm_cupping_v1.rooms) >= 24 OR
     (SELECT count(*) FROM bm_cupping_v1.rooms
       WHERE state->'revealed' IS DISTINCT FROM 'true'::jsonb
         AND state->'cancelled' IS DISTINCT FROM 'true'::jsonb) >= 6 THEN RETURN false; END IF;
 IF EXISTS (SELECT 1 FROM bm_cupping_v1.rooms WHERE id=p_id) THEN RETURN false; END IF;
 DELETE FROM bm_cupping_v1.organizers WHERE digest=p_grant_digest AND expires_at > statement_timestamp();
 IF NOT FOUND THEN RETURN false; END IF;
 -- A failed insert rolls back organizer redemption too.
 INSERT INTO bm_cupping_v1.rooms(id,state) VALUES(p_id,p_state);
 RETURN true;
END
$$;
CREATE FUNCTION public.bm_cupping_v1_read(p_id text, p_token text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE result jsonb;
BEGIN
 IF NOT coalesce(bm_cupping_v1.authorized(p_token), false) THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
 SELECT jsonb_build_object('version',version,'state',state) INTO result
 FROM bm_cupping_v1.rooms WHERE id=p_id AND expires_at > statement_timestamp();
 RETURN result;
END
$$;
CREATE FUNCTION public.bm_cupping_v1_replace(p_id text, p_version int, p_state jsonb, p_token text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 IF NOT coalesce(bm_cupping_v1.authorized(p_token), false) THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
 UPDATE bm_cupping_v1.rooms SET version=version+1,state=p_state WHERE id=p_id
   AND version=p_version AND expires_at > statement_timestamp();
 RETURN FOUND;
END
$$;
REVOKE ALL ON FUNCTION public.bm_cupping_v1_create(text,jsonb,text,text),
 public.bm_cupping_v1_read(text,text),public.bm_cupping_v1_replace(text,int,jsonb,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bm_cupping_v1_create(text,jsonb,text,text),
 public.bm_cupping_v1_read(text,text),public.bm_cupping_v1_replace(text,int,jsonb,text) TO anon;
