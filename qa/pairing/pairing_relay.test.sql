-- Проверки QA-SQL relay на одноразовой базе. Запуск:
--   psql -v ON_ERROR_STOP=1 -U postgres -d brewmate -f qa/pairing/pairing_relay.test.sql
-- Всё выполняется в транзакции и откатывается: база остаётся чистой.
-- Токен фиксированный и существует только в тестовой базе.

\set ON_ERROR_STOP on
BEGIN;

INSERT INTO bm_pairing_v1.access (token_digest)
VALUES (encode(sha256(convert_to('qa-pairing-token', 'UTF8')), 'hex'));

DO $$
BEGIN
  IF has_schema_privilege('anon', 'bm_pairing_v1', 'USAGE')
     OR has_table_privilege('anon', 'bm_pairing_v1.sessions', 'SELECT')
     OR has_table_privilege('authenticated', 'bm_pairing_v1.sessions', 'SELECT')
     OR has_table_privilege('service_role', 'bm_pairing_v1.sessions', 'SELECT') THEN
    RAISE EXCEPTION 'TEST_FAILED: direct pairing storage access is granted';
  END IF;
  IF has_function_privilege('authenticated', 'public.bm_pairing_v1_read(text, text)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.bm_pairing_v1_read(text, text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'TEST_FAILED: authenticated/service_role can execute the relay RPC';
  END IF;
  IF NOT has_function_privilege('anon', 'public.bm_pairing_v1_read(text, text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'TEST_FAILED: anon cannot execute the relay RPC';
  END IF;
  IF has_function_privilege('anon', 'public.bm_pairing_v1_authorized(text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.bm_pairing_v1_valid_state(jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'TEST_FAILED: internal pairing helpers are exposed';
  END IF;
  IF (SELECT relrowsecurity FROM pg_class WHERE oid = 'bm_pairing_v1.sessions'::regclass) IS NOT TRUE THEN
    RAISE EXCEPTION 'TEST_FAILED: RLS is not enabled';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'bm_pairing_v1') THEN
    RAISE EXCEPTION 'TEST_FAILED: pairing storage must have no RLS policy';
  END IF;
END;
$$;

-- Роль authenticated получает именно отказ прав 42501 на уровне базы
-- (PostgREST скрывает функцию от роли как несуществующую).
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  BEGIN
    PERFORM public.bm_pairing_v1_read('qa-pairing-token', repeat('a', 32));
    RAISE EXCEPTION 'TEST_FAILED: authenticated executed the relay RPC';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;
END;
$$;
RESET ROLE;

-- Неверный или отсутствующий токен отклоняется до любых данных.
DO $$
DECLARE
  state jsonb := jsonb_build_object('kind', 'brewmate-pairing-v1', 'expiresAt', 9999999999999, 'snapshot', '{}'::jsonb);
BEGIN
  BEGIN
    PERFORM public.bm_pairing_v1_create('wrong-token', repeat('1', 32), state);
    RAISE EXCEPTION 'TEST_FAILED: wrong token accepted';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;
  BEGIN
    PERFORM public.bm_pairing_v1_read(NULL, repeat('1', 32));
    RAISE EXCEPTION 'TEST_FAILED: missing token accepted';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;
  BEGIN
    PERFORM public.bm_pairing_v1_sweep('wrong-token');
    RAISE EXCEPTION 'TEST_FAILED: wrong token swept';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;
END;
$$;

-- Даже случайно выданный грант не открывает строки: политик нет.
INSERT INTO bm_pairing_v1.sessions (id, state)
VALUES (repeat('a', 32), jsonb_build_object('kind', 'brewmate-pairing-v1', 'expiresAt', 9999999999999, 'snapshot', '{}'::jsonb));
GRANT USAGE ON SCHEMA bm_pairing_v1 TO anon;
GRANT SELECT ON bm_pairing_v1.sessions TO anon;
SET LOCAL ROLE anon;
DO $$
BEGIN
  IF (SELECT count(*) FROM bm_pairing_v1.sessions) <> 0 THEN
    RAISE EXCEPTION 'TEST_FAILED: RLS exposed pairing rows to anon';
  END IF;
END;
$$;
RESET ROLE;

-- Общие атомарные квоты: число активных сессий и объём хранения.
DO $$
DECLARE
  state jsonb := jsonb_build_object('kind', 'brewmate-pairing-v1', 'expiresAt', 9999999999999, 'snapshot', '{}'::jsonb);
BEGIN
  UPDATE bm_pairing_v1.limits SET max_sessions = 2, max_bytes = 1000000 WHERE id = 1;
  IF public.bm_pairing_v1_create('qa-pairing-token', repeat('b', 32), state) IS NOT TRUE THEN
    RAISE EXCEPTION 'TEST_FAILED: first create failed';
  END IF;
  -- Повторный create того же id не увеличивает счётчик.
  IF public.bm_pairing_v1_create('qa-pairing-token', repeat('b', 32), state) IS NOT FALSE THEN
    RAISE EXCEPTION 'TEST_FAILED: duplicate create was accepted';
  END IF;
  BEGIN
    PERFORM public.bm_pairing_v1_create('qa-pairing-token', repeat('c', 32), state);
    RAISE EXCEPTION 'TEST_FAILED: session quota was not enforced';
  EXCEPTION WHEN SQLSTATE '54000' THEN NULL;
  END;
  UPDATE bm_pairing_v1.limits SET max_bytes = 2000 WHERE id = 1;
  BEGIN
    PERFORM public.bm_pairing_v1_create('qa-pairing-token', repeat('d', 32),
      jsonb_build_object('kind', 'brewmate-pairing-v1', 'expiresAt', 9999999999999, 'snapshot', jsonb_build_object('big', repeat('y', 3000))));
    RAISE EXCEPTION 'TEST_FAILED: storage quota was not enforced';
  EXCEPTION WHEN SQLSTATE '54000' THEN NULL;
  END;
  UPDATE bm_pairing_v1.limits SET max_sessions = 32, max_bytes = 67108864 WHERE id = 1;
END;
$$;

-- Уникальность создания и отказ устаревшей версии (CAS).
DO $$
DECLARE
  state jsonb := jsonb_build_object('kind', 'brewmate-pairing-v1', 'expiresAt', 9999999999999, 'snapshot', '{}'::jsonb);
  version bigint;
BEGIN
  IF public.bm_pairing_v1_create('qa-pairing-token', repeat('e', 32), state) IS NOT TRUE THEN
    RAISE EXCEPTION 'TEST_FAILED: create failed';
  END IF;
  IF public.bm_pairing_v1_create('qa-pairing-token', repeat('e', 32), state) IS NOT FALSE THEN
    RAISE EXCEPTION 'TEST_FAILED: duplicate create was accepted';
  END IF;
  IF public.bm_pairing_v1_replace('qa-pairing-token', repeat('e', 32), 0, state) IS NOT TRUE THEN
    RAISE EXCEPTION 'TEST_FAILED: first replace failed';
  END IF;
  IF public.bm_pairing_v1_replace('qa-pairing-token', repeat('e', 32), 0, state) IS NOT FALSE THEN
    RAISE EXCEPTION 'TEST_FAILED: stale replace won';
  END IF;
  SELECT p.version INTO version FROM bm_pairing_v1.sessions p WHERE p.id = repeat('e', 32);
  IF version <> 1 THEN
    RAISE EXCEPTION 'TEST_FAILED: version % after one replace', version;
  END IF;
END;
$$;

-- TTL и повреждённые строки не остаются навсегда.
INSERT INTO bm_pairing_v1.sessions (id, version, state, created_at) VALUES
  (repeat('1', 32), 0, jsonb_build_object('kind', 'brewmate-pairing-v1', 'expiresAt', 1, 'snapshot', '{}'::jsonb), now()),
  (repeat('2', 32), 0, '{"broken":true}'::jsonb, now() - interval '25 hours'),
  (repeat('3', 32), 0, jsonb_build_object('expiresAt', '99999999999999999999'), now() - interval '25 hours'),
  (repeat('4', 32), 0, '[]'::jsonb, now() - interval '25 hours');
SELECT public.bm_pairing_v1_sweep('qa-pairing-token');
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM bm_pairing_v1.sessions
    WHERE id IN (repeat('1', 32), repeat('2', 32), repeat('3', 32), repeat('4', 32))
  ) THEN
    RAISE EXCEPTION 'TEST_FAILED: sweep left expired or corrupt rows';
  END IF;
END;
$$;

ROLLBACK;
