-- Run only against the isolated host QA database, after provisioning. All changes roll back.
BEGIN;
DO $$
DECLARE
  host_id uuid := (SELECT id FROM auth.users WHERE email='host@example.test');
  token text := repeat('ab', 32);
  code_digest text := encode(sha256(convert_to(repeat('cd',32),'UTF8')),'hex');
  existing_id text := repeat('1',32);
  next_id text := repeat('2',32);
  fallback_id text := repeat('3',32);
  role_name text;
  relation text;
  rpc text;
BEGIN
  IF host_id IS NULL THEN RAISE EXCEPTION 'Missing isolated host fixture'; END IF;
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF has_schema_privilege(role_name, 'bm_cupping_v1', 'USAGE') THEN
      RAISE EXCEPTION '% can access private schema', role_name;
    END IF;
    FOREACH relation IN ARRAY ARRAY['access','organizers','rooms','hosts'] LOOP
      IF has_table_privilege(role_name, 'bm_cupping_v1.' || relation, 'SELECT,INSERT,UPDATE,DELETE') THEN
        RAISE EXCEPTION '% can access % directly', role_name, relation;
      END IF;
      IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid=('bm_cupping_v1.' || relation)::regclass) THEN
        RAISE EXCEPTION 'RLS missing for %', relation;
      END IF;
    END LOOP;
  END LOOP;
  FOREACH rpc IN ARRAY ARRAY['bm_cupping_v1_create(text,jsonb,text,text)','bm_cupping_v1_read(text,text)','bm_cupping_v1_replace(text,integer,jsonb,text)'] LOOP
    IF NOT (SELECT prosecdef AND proconfig @> ARRAY['search_path=""'] FROM pg_proc WHERE oid=('public.' || rpc)::regprocedure) THEN
      RAISE EXCEPTION 'Wrong security configuration: %', rpc;
    END IF;
    IF NOT has_function_privilege('anon', 'public.' || rpc, 'EXECUTE') OR has_function_privilege('authenticated', 'public.' || rpc, 'EXECUTE') THEN
      RAISE EXCEPTION 'Wrong RPC grants: %', rpc;
    END IF;
  END LOOP;
  -- Trusted server RPC identity, not a browser JWT claim. The token must be correct.
  BEGIN
    PERFORM public.bm_cupping_v1_create(existing_id, '{}'::jsonb, 'host:' || host_id, repeat('0',64));
    RAISE EXCEPTION 'Forged RPC accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  IF NOT public.bm_cupping_v1_create(existing_id, '{"witness":true}'::jsonb, 'host:' || host_id, token) THEN
    RAISE EXCEPTION 'Granted host rejected';
  END IF;
  UPDATE bm_cupping_v1.hosts SET revoked_at=clock_timestamp() WHERE user_id=host_id;
  BEGIN
    PERFORM public.bm_cupping_v1_create(next_id, '{}'::jsonb, 'host:' || host_id, token);
    RAISE EXCEPTION 'Revoked host created another room';
  EXCEPTION WHEN SQLSTATE 'PT403' THEN NULL;
  END;
  IF public.bm_cupping_v1_read(existing_id, token)#>>'{state,witness}' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Existing room lost after revocation';
  END IF;
  INSERT INTO bm_cupping_v1.organizers VALUES(code_digest, clock_timestamp()+interval '1 hour');
  IF NOT public.bm_cupping_v1_create(fallback_id, '{}'::jsonb, code_digest, token) THEN
    RAISE EXCEPTION 'Organizer code no longer works';
  END IF;
  IF public.bm_cupping_v1_create(next_id, '{}'::jsonb, code_digest, token) THEN
    RAISE EXCEPTION 'Organizer code reused';
  END IF;
  -- Real capacity: completed and cancelled rows release an active slot;
  -- reports are retained and a separate ceiling keeps the database bounded.
  UPDATE bm_cupping_v1.hosts SET revoked_at=NULL WHERE user_id=host_id;
  FOR i IN 4..7 LOOP
    IF NOT public.bm_cupping_v1_create(lpad(i::text,32,'0'), '{}'::jsonb, 'host:' || host_id, token) THEN
      RAISE EXCEPTION 'Active slot unexpectedly unavailable';
    END IF;
  END LOOP;
  IF public.bm_cupping_v1_create(next_id, '{}'::jsonb, 'host:' || host_id, token) THEN
    RAISE EXCEPTION 'Seventh active room accepted';
  END IF;
  IF NOT public.bm_cupping_v1_replace(existing_id,0,'{"revealed":true,"witness":true}'::jsonb,token) THEN
    RAISE EXCEPTION 'Reveal CAS failed';
  END IF;
  IF NOT public.bm_cupping_v1_create(next_id, '{}'::jsonb, 'host:' || host_id, token) THEN
    RAISE EXCEPTION 'Revealed room did not free active slot';
  END IF;
  IF public.bm_cupping_v1_read(existing_id,token)#>>'{state,witness}' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Revealed result was deleted';
  END IF;
  IF NOT public.bm_cupping_v1_replace(fallback_id,0,'{"cancelled":true}'::jsonb,token) THEN
    RAISE EXCEPTION 'Cancellation CAS failed';
  END IF;
  IF NOT public.bm_cupping_v1_create(lpad('8',32,'0'), '{}'::jsonb, 'host:' || host_id, token) THEN
    RAISE EXCEPTION 'Cancelled room did not free active slot';
  END IF;
  FOR i IN 9..24 LOOP
    -- Close previous fixture rooms without removing rows. All remain within TTL.
    UPDATE bm_cupping_v1.rooms SET state='{"revealed":true}'::jsonb WHERE state='{}'::jsonb;
    IF NOT public.bm_cupping_v1_create(lpad(i::text,32,'0'), '{}'::jsonb, 'host:' || host_id, token) THEN
      RAISE EXCEPTION 'Absolute ceiling applied early: %', i;
    END IF;
  END LOOP;
  IF public.bm_cupping_v1_create(lpad('25',32,'0'), '{}'::jsonb, 'host:' || host_id, token) THEN
    RAISE EXCEPTION 'Absolute room ceiling exceeded';
  END IF;

END $$;
SET LOCAL ROLE anon;
DO $$ BEGIN
  BEGIN
    PERFORM * FROM bm_cupping_v1.hosts;
    RAISE EXCEPTION 'anon hosts read succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.bm_cupping_v1_read(repeat('1',32), repeat('0',64));
    RAISE EXCEPTION 'anon read with forged token succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  BEGIN
    PERFORM * FROM bm_cupping_v1.rooms;
    RAISE EXCEPTION 'authenticated rooms read succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.bm_cupping_v1_read(repeat('1',32), repeat('ab',32));
    RAISE EXCEPTION 'authenticated RPC grant unexpectedly allowed';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;
ROLLBACK;
