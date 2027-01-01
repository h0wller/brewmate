-- Isolated QA only, after host-self-service.sql. Synthetic users/proofs are
-- not OAuth sessions; HTTP verification is exercised separately. All writes rollback.
BEGIN;
DO $$
DECLARE
  token text := repeat('ab',32);
  self_id uuid := 'b0000000-0000-4000-8000-000000000001';
  manual_id uuid := 'b0000000-0000-4000-8000-000000000002';
  new_id uuid := 'b0000000-0000-4000-8000-000000000003';
  proof text := 'host-google:' || self_id || ':synthetic-google-subject';
  new_proof text := 'host-google:' || new_id || ':other-synthetic-subject';
  room text := repeat('a',32);
  other_room text := repeat('b',32);
  third_room text := repeat('c',32);
BEGIN
  INSERT INTO auth.users(id,email) VALUES(self_id,'self@qa.invalid'),(manual_id,'manual@qa.invalid'),(new_id,'new@qa.invalid');
  INSERT INTO bm_cupping_v1.hosts(user_id,expires_at) VALUES(manual_id,clock_timestamp()-interval '1 second');
  -- Forged private token, ordinary confirmed account without entitlement,
  -- malformed proof, and expired manual must never create a grant or room.
  BEGIN
    PERFORM public.bm_cupping_v1_create(room,'{}',proof,repeat('0',64));
    RAISE EXCEPTION 'forged private token accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.bm_cupping_v1_create(room,'{}','host:'||self_id,token);
    RAISE EXCEPTION 'unentitled ordinary account accepted';
  EXCEPTION WHEN SQLSTATE 'PT403' THEN NULL; END;
  BEGIN
    PERFORM public.bm_cupping_v1_create(room,'{}','host-google:'||manual_id||':manual-google',token);
    RAISE EXCEPTION 'expired manual host regranted';
  EXCEPTION WHEN SQLSTATE 'PT403' THEN NULL; END;
  BEGIN
    PERFORM public.bm_cupping_v1_create(room,'{}','host-google:malformed',token);
    RAISE EXCEPTION 'malformed self proof accepted';
  EXCEPTION WHEN SQLSTATE 'PT403' THEN NULL; END;
  IF EXISTS(SELECT 1 FROM bm_cupping_v1.hosts WHERE user_id=self_id) THEN RAISE EXCEPTION 'orphan grant before create'; END IF;
  -- Failing INSERT rolls back grant atomically, collision returns false before grant.
  BEGIN
    PERFORM public.bm_cupping_v1_create('invalid-room-id','{}',proof,token);
    RAISE EXCEPTION 'invalid id inserted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  IF EXISTS(SELECT 1 FROM bm_cupping_v1.hosts WHERE user_id=self_id) THEN RAISE EXCEPTION 'orphan grant after failed insert'; END IF;
  IF NOT public.bm_cupping_v1_create(room,'{"witness":true}',proof,token) THEN RAISE EXCEPTION 'verified proof rejected'; END IF;
  IF NOT EXISTS(SELECT 1 FROM bm_cupping_v1.hosts WHERE user_id=self_id AND grant_origin='google-self' AND google_subject='synthetic-google-subject') THEN RAISE EXCEPTION 'grant origin/subject missing'; END IF;
  IF NOT EXISTS(SELECT 1 FROM bm_cupping_v1.rooms WHERE id=room AND host_user_id=self_id AND host_google_subject='synthetic-google-subject') THEN RAISE EXCEPTION 'private owner metadata missing'; END IF;
  IF public.bm_cupping_v1_create(room,'{}',new_proof,token) THEN RAISE EXCEPTION 'collision inserted'; END IF;
  IF EXISTS(SELECT 1 FROM bm_cupping_v1.hosts WHERE user_id=new_id) THEN RAISE EXCEPTION 'orphan grant after collision'; END IF;
  IF public.bm_cupping_v1_read(room,token) IS DISTINCT FROM '{"version":0,"state":{"witness":true}}'::jsonb THEN RAISE EXCEPTION 'private metadata leaked'; END IF;
  BEGIN
    PERFORM public.bm_cupping_v1_create(other_room,'{}','host:'||self_id,token);
    RAISE EXCEPTION 'OFF/ordinary proof accepted persisted self-service grant';
  EXCEPTION WHEN SQLSTATE 'PT403' THEN NULL; END;
  BEGIN
    PERFORM public.bm_cupping_v1_create(other_room,'{}','host-google:'||self_id||':wrong-subject',token);
    RAISE EXCEPTION 'different Google subject accepted';
  EXCEPTION WHEN SQLSTATE 'PT403' THEN NULL; END;
  IF NOT public.bm_cupping_v1_create(other_room,'{}',proof,token) THEN RAISE EXCEPTION 'second active self slot rejected'; END IF;
  IF public.bm_cupping_v1_create(third_room,'{}',proof,token) THEN RAISE EXCEPTION 'third unfinished self room accepted'; END IF;
  IF NOT public.bm_cupping_v1_replace(room,0,'{"revealed":true}',token) THEN RAISE EXCEPTION 'room could not finish while host OFF'; END IF;
  IF NOT public.bm_cupping_v1_create(third_room,'{}',proof,token) THEN RAISE EXCEPTION 'completed room did not free active slot'; END IF;
  FOR i IN 4..6 LOOP
    UPDATE bm_cupping_v1.rooms SET state='{"revealed":true}' WHERE host_user_id=self_id;
    IF NOT public.bm_cupping_v1_create(lpad(i::text,32,'d'),'{}',proof,token) THEN RAISE EXCEPTION 'self absolute cap applied early'; END IF;
  END LOOP;
  UPDATE bm_cupping_v1.rooms SET state='{"revealed":true}' WHERE host_user_id=self_id;
  IF public.bm_cupping_v1_create(lpad('7',32,'d'),'{}',proof,token) THEN RAISE EXCEPTION 'seventh retained self room accepted'; END IF;
  -- Existing/manual revocation and expiry must not turn into self-service grant.
  UPDATE bm_cupping_v1.hosts SET revoked_at=clock_timestamp() WHERE user_id=self_id;
  BEGIN
    PERFORM public.bm_cupping_v1_create(lpad('7',32,'d'),'{}',proof,token);
    RAISE EXCEPTION 'revoked self grant accepted';
  EXCEPTION WHEN SQLSTATE 'PT403' THEN NULL; END;
  IF NOT public.bm_cupping_v1_replace(other_room,0,'{"cancelled":true}',token) THEN RAISE EXCEPTION 'revoked host room cannot finish'; END IF;
  UPDATE bm_cupping_v1.hosts SET revoked_at=NULL,expires_at=clock_timestamp()-interval '1 second' WHERE user_id=self_id;
  BEGIN
    PERFORM public.bm_cupping_v1_create(lpad('7',32,'d'),'{}',proof,token);
    RAISE EXCEPTION 'expired self grant accepted';
  EXCEPTION WHEN SQLSTATE 'PT403' THEN NULL; END;
  UPDATE bm_cupping_v1.hosts SET expires_at='infinity',revoked_at=clock_timestamp() WHERE user_id=manual_id;
  BEGIN
    PERFORM public.bm_cupping_v1_create(lpad('7',32,'d'),'{}','host-google:'||manual_id||':manual-google',token);
    RAISE EXCEPTION 'revoked manual host regranted';
  EXCEPTION WHEN SQLSTATE 'PT403' THEN NULL; END;
  IF NOT EXISTS (SELECT 1 FROM bm_cupping_v1.hosts WHERE user_id=manual_id AND grant_origin='manual' AND google_subject IS NULL) THEN RAISE EXCEPTION 'manual grant origin changed'; END IF;
  -- A revoked Google identity remains revoked if Auth deletes its user,
  -- then creates another UUID for the same provider subject.
  DELETE FROM auth.users WHERE id=self_id;
  INSERT INTO auth.users(id,email) VALUES(self_id,'recreated@qa.invalid');
  DELETE FROM bm_cupping_v1.rooms WHERE host_user_id=self_id;
  BEGIN
    PERFORM public.bm_cupping_v1_create(lpad('7',32,'d'),'{}',proof,token);
    RAISE EXCEPTION 'recreated identity bypassed revoked/expired grant';
  EXCEPTION WHEN SQLSTATE 'PT403' THEN NULL; END;
  BEGIN
    PERFORM public.bm_cupping_v1_create(lpad('7',32,'d'),'{}','host-google:'||new_id||':synthetic-google-subject',token);
    RAISE EXCEPTION 'new UUID bypassed durable revocation';
  EXCEPTION WHEN SQLSTATE 'PT403' THEN NULL; END;
  IF NOT EXISTS (SELECT 1 FROM bm_cupping_v1.host_google_revocations
    WHERE subject_digest=sha256(convert_to('synthetic-google-subject','UTF8'))) THEN
    RAISE EXCEPTION 'durable digest missing';
  END IF;
  -- Keep full existing global guard: no new grant when six manual rooms are active.
  UPDATE bm_cupping_v1.hosts SET revoked_at=NULL WHERE user_id=manual_id;
  FOR i IN 1..6 LOOP
    IF NOT public.bm_cupping_v1_create(lpad(i::text,32,'e'),'{}','host:'||manual_id,token) THEN RAISE EXCEPTION 'manual global cap changed'; END IF;
  END LOOP;
  IF public.bm_cupping_v1_create(repeat('f',32),'{}',new_proof,token) THEN RAISE EXCEPTION 'global cap bypassed'; END IF;
  IF EXISTS(SELECT 1 FROM bm_cupping_v1.hosts WHERE user_id=new_id) THEN RAISE EXCEPTION 'orphan grant after global cap'; END IF;
END $$;
SET LOCAL ROLE anon;
DO $$ BEGIN
  BEGIN
    PERFORM host_user_id,host_google_subject FROM bm_cupping_v1.rooms;
    RAISE EXCEPTION 'anon read owner metadata';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM subject_digest FROM bm_cupping_v1.host_google_revocations;
    RAISE EXCEPTION 'anon read revocation witness';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
ROLLBACK;
