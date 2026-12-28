-- Synthetic provider identities in a disposable local PostgreSQL only.
-- This tests the real migration/RPC contract, not live Telegram/GoTrue identity proof.
BEGIN;
DO $$
DECLARE
  token text := repeat('ab',32);
  tg uuid := 'e0000000-0000-4000-8000-000000000001';
  google_id uuid := 'e0000000-0000-4000-8000-000000000002';
  replacement uuid := 'e0000000-0000-4000-8000-000000000003';
  newcomer uuid := 'e0000000-0000-4000-8000-000000000004';
  manual_id uuid := (SELECT id FROM auth.users WHERE email='host@example.test');
  opaque text := 'same-synthetic-subject';
  tg_proof text := 'host-telegram:'||tg||':'||opaque;
  google_proof text := 'host-google:'||google_id||':'||opaque;
  r1 text := repeat('a',32);
  r2 text := repeat('b',32);
  r3 text := repeat('c',32);
  google_room text := repeat('d',32);
BEGIN
  INSERT INTO auth.users(id,email) VALUES(tg,NULL),(google_id,'google@qa.invalid'),(replacement,NULL),(newcomer,NULL);
  BEGIN
    PERFORM public.bm_cupping_v1_create(r1,'{}',tg_proof,repeat('0',64));
    RAISE EXCEPTION 'forged token accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.bm_cupping_v1_create(r1,'{}','host-telegram:'||tg||':invalid:subject',token);
    RAISE EXCEPTION 'malformed provider proof accepted';
  EXCEPTION WHEN SQLSTATE 'PT403' THEN NULL; END;
  BEGIN
    PERFORM public.bm_cupping_v1_create('invalid-room-id','{}',tg_proof,token);
    RAISE EXCEPTION 'invalid id inserted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  IF EXISTS(SELECT 1 FROM bm_cupping_v1.hosts WHERE user_id=tg) THEN RAISE EXCEPTION 'orphan grant after rollback'; END IF;
  IF NOT public.bm_cupping_v1_create(r1,'{"witness":true}',tg_proof,token) THEN RAISE EXCEPTION 'email-less Telegram rejected'; END IF;
  IF NOT public.bm_cupping_v1_create(google_room,'{}',google_proof,token) THEN RAISE EXCEPTION 'provider namespaces collided'; END IF;
  IF NOT EXISTS(SELECT 1 FROM bm_cupping_v1.hosts WHERE user_id=tg AND grant_origin='telegram-self' AND google_subject='telegram:'||opaque) THEN RAISE EXCEPTION 'Telegram entitlement provenance missing'; END IF;
  IF NOT EXISTS(SELECT 1 FROM bm_cupping_v1.hosts WHERE user_id=google_id AND grant_origin='google-self' AND google_subject=opaque) THEN RAISE EXCEPTION 'Google entitlement provenance changed'; END IF;
  IF public.bm_cupping_v1_read(r1,token) IS DISTINCT FROM '{"version":0,"state":{"witness":true}}'::jsonb THEN RAISE EXCEPTION 'private owner metadata leaked'; END IF;
  BEGIN
    PERFORM public.bm_cupping_v1_create(r2,'{}','host:'||tg,token);
    RAISE EXCEPTION 'OFF/ordinary proof accepted Telegram grant';
  EXCEPTION WHEN SQLSTATE 'PT403' THEN NULL; END;
  BEGIN
    PERFORM public.bm_cupping_v1_create(r2,'{}','host-google:'||tg||':'||opaque,token);
    RAISE EXCEPTION 'cross-provider proof accepted';
  EXCEPTION WHEN SQLSTATE 'PT403' THEN NULL; END;
  IF NOT public.bm_cupping_v1_create(r2,'{}',tg_proof,token) THEN RAISE EXCEPTION 'second active slot rejected'; END IF;
  IF public.bm_cupping_v1_create(r3,'{}',tg_proof,token) THEN RAISE EXCEPTION 'third unfinished room accepted'; END IF;
  IF NOT public.bm_cupping_v1_replace(r1,0,'{"revealed":true}',token) THEN RAISE EXCEPTION 'old room cannot finish while OFF'; END IF;
  IF NOT public.bm_cupping_v1_create(r3,'{}',tg_proof,token) THEN RAISE EXCEPTION 'finished room did not free active slot'; END IF;
  FOR i IN 4..6 LOOP
    UPDATE bm_cupping_v1.rooms SET state='{"revealed":true}' WHERE host_user_id=tg;
    IF NOT public.bm_cupping_v1_create(lpad(i::text,32,'e'),'{}',tg_proof,token) THEN RAISE EXCEPTION 'six retained cap applied early'; END IF;
  END LOOP;
  UPDATE bm_cupping_v1.rooms SET state='{"revealed":true}' WHERE host_user_id=tg;
  IF public.bm_cupping_v1_create(lpad('7',32,'e'),'{}',tg_proof,token) THEN RAISE EXCEPTION 'seventh retained room accepted'; END IF;
  UPDATE bm_cupping_v1.hosts SET revoked_at=clock_timestamp() WHERE user_id=tg;
  DELETE FROM auth.users WHERE id=tg;
  BEGIN
    PERFORM public.bm_cupping_v1_create(lpad('7',32,'e'),'{}','host-telegram:'||replacement||':'||opaque,token);
    RAISE EXCEPTION 'new UUID bypassed durable revocation';
  EXCEPTION WHEN SQLSTATE 'PT403' THEN NULL; END;
  IF NOT EXISTS(SELECT 1 FROM bm_cupping_v1.host_google_revocations WHERE subject_digest=sha256(convert_to('telegram:'||opaque,'UTF8'))) THEN RAISE EXCEPTION 'revocation digest missing'; END IF;
  IF EXISTS(SELECT 1 FROM bm_cupping_v1.host_google_revocations WHERE subject_digest=sha256(convert_to(opaque,'UTF8'))) THEN RAISE EXCEPTION 'Telegram revocation contaminated Google'; END IF;
  IF NOT public.bm_cupping_v1_replace(r2,0,'{"cancelled":true}',token) THEN RAISE EXCEPTION 'revoked host room cannot finish'; END IF;
  -- Google remains able to use its own subject after Telegram revocation.
  IF NOT public.bm_cupping_v1_create(lpad('8',32,'e'),'{}',google_proof,token) THEN RAISE EXCEPTION 'Google namespace revoked'; END IF;
  FOR i IN 1..4 LOOP
    IF NOT public.bm_cupping_v1_create(lpad(i::text,32,'f'),'{}','host:'||manual_id,token) THEN RAISE EXCEPTION 'manual capacity changed'; END IF;
  END LOOP;
  IF public.bm_cupping_v1_create(lpad('5',32,'f'),'{}','host-telegram:'||newcomer||':new-subject',token) THEN RAISE EXCEPTION 'global active cap bypassed'; END IF;
  IF EXISTS(SELECT 1 FROM bm_cupping_v1.hosts WHERE user_id=newcomer) THEN RAISE EXCEPTION 'orphan grant after limit'; END IF;
END $$;
SET LOCAL ROLE anon;
DO $$ BEGIN
  BEGIN
    PERFORM subject_digest FROM bm_cupping_v1.host_google_revocations;
    RAISE EXCEPTION 'anonymous revocation metadata exposed';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
ROLLBACK;
