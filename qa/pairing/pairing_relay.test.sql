-- Проверки QA-SQL relay на одноразовой базе. Запуск:
--   psql -v ON_ERROR_STOP=1 -U postgres -d brewmate -f qa/pairing/pairing_relay.test.sql
-- Всё выполняется в транзакции и откатывается: база остаётся чистой.
-- Токен фиксированный и существует только в тестовой базе.

\set ON_ERROR_STOP on
BEGIN;

INSERT INTO bm_pairing_v1.access (token_digest)
VALUES (encode(sha256(convert_to('qa-pairing-token', 'UTF8')), 'hex'));

-- Одноразовые допуски к созданию сессий (только digest, токены существуют
-- только в этой тестовой базе). Каждый create расходует ровно один допуск.
INSERT INTO bm_pairing_v1.admissions (token_digest) VALUES
  (encode(sha256(convert_to('qa-admission-1', 'UTF8')), 'hex')),
  (encode(sha256(convert_to('qa-admission-2', 'UTF8')), 'hex')),
  (encode(sha256(convert_to('qa-admission-3', 'UTF8')), 'hex')),
  (encode(sha256(convert_to('qa-admission-4', 'UTF8')), 'hex')),
  (encode(sha256(convert_to('qa-admission-5', 'UTF8')), 'hex')),
  (encode(sha256(convert_to('qa-admission-6', 'UTF8')), 'hex'));

DO $$
BEGIN
  IF has_schema_privilege('anon', 'bm_pairing_v1', 'USAGE')
     OR has_table_privilege('anon', 'bm_pairing_v1.sessions', 'SELECT')
     OR has_table_privilege('authenticated', 'bm_pairing_v1.sessions', 'SELECT')
     OR has_table_privilege('service_role', 'bm_pairing_v1.sessions', 'SELECT') THEN
    RAISE EXCEPTION 'TEST_FAILED: direct pairing storage access is granted';
  END IF;
  IF has_table_privilege('anon', 'bm_pairing_v1.admissions', 'SELECT')
     OR has_table_privilege('authenticated', 'bm_pairing_v1.admissions', 'SELECT')
     OR has_table_privilege('service_role', 'bm_pairing_v1.admissions', 'SELECT') THEN
    RAISE EXCEPTION 'TEST_FAILED: admissions storage access is granted';
  END IF;
  IF (SELECT relrowsecurity FROM pg_class WHERE oid = 'bm_pairing_v1.admissions'::regclass) IS NOT TRUE THEN
    RAISE EXCEPTION 'TEST_FAILED: RLS is not enabled on admissions';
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
    PERFORM public.bm_pairing_v1_create('wrong-token', 'qa-admission-1', repeat('1', 32), state);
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
-- Расход допуска и создание — одна транзакция; отказ квоты не сжигает допуск.
DO $$
DECLARE
  state jsonb := jsonb_build_object('kind', 'brewmate-pairing-v1', 'hostDigest', repeat('h', 64),
    'snapshot', '{}'::jsonb, 'updatedAt', '2026-01-01T00:00:00.000Z', 'expiresAt', 9999999999999, 'createdAt', 1);
  big jsonb := jsonb_build_object('kind', 'brewmate-pairing-v1', 'hostDigest', repeat('h', 64),
    'snapshot', jsonb_build_object('big', repeat('y', 3000)), 'updatedAt', '2026-01-01T00:00:00.000Z',
    'expiresAt', 9999999999999, 'createdAt', 1);
BEGIN
  UPDATE bm_pairing_v1.limits SET max_sessions = 2, max_bytes = 1000000 WHERE id = 1;
  IF public.bm_pairing_v1_create('qa-pairing-token', 'qa-admission-1', repeat('b', 32), state) IS NOT TRUE THEN
    RAISE EXCEPTION 'TEST_FAILED: first create failed';
  END IF;
  -- Идемпотентный повтор той же сессии с теми же host-credentials и payload.
  IF public.bm_pairing_v1_create('qa-pairing-token', 'qa-admission-1', repeat('b', 32), state) IS NOT TRUE THEN
    RAISE EXCEPTION 'TEST_FAILED: idempotent replay failed';
  END IF;
  -- Расходованный допуск не принимает новую сессию.
  BEGIN
    PERFORM public.bm_pairing_v1_create('qa-pairing-token', 'qa-admission-1', repeat('c', 32), state);
    RAISE EXCEPTION 'TEST_FAILED: used admission accepted';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;
  -- Отказ квоты не сжигает допуск: после снятия лимита тот же допуск создаёт сессию.
  BEGIN
    PERFORM public.bm_pairing_v1_create('qa-pairing-token', 'qa-admission-2', repeat('c', 32), state);
    RAISE EXCEPTION 'TEST_FAILED: session quota was not enforced';
  EXCEPTION WHEN SQLSTATE '54000' THEN NULL;
  END;
  UPDATE bm_pairing_v1.limits SET max_sessions = 32 WHERE id = 1;
  IF public.bm_pairing_v1_create('qa-pairing-token', 'qa-admission-2', repeat('c', 32), state) IS NOT TRUE THEN
    RAISE EXCEPTION 'TEST_FAILED: admission burned on quota refusal';
  END IF;
  UPDATE bm_pairing_v1.limits SET max_bytes = 2000 WHERE id = 1;
  BEGIN
    PERFORM public.bm_pairing_v1_create('qa-pairing-token', 'qa-admission-3', repeat('d', 32), big);
    RAISE EXCEPTION 'TEST_FAILED: storage quota was not enforced';
  EXCEPTION WHEN SQLSTATE '54000' THEN NULL;
  END;
  UPDATE bm_pairing_v1.limits SET max_bytes = 67108864 WHERE id = 1;
  IF public.bm_pairing_v1_create('qa-pairing-token', 'qa-admission-3', repeat('d', 32), big) IS NOT TRUE THEN
    RAISE EXCEPTION 'TEST_FAILED: admission burned on storage quota refusal';
  END IF;
  UPDATE bm_pairing_v1.limits SET max_sessions = 32, max_bytes = 67108864 WHERE id = 1;
END;
$$;

-- Уникальность создания и отказ устаревшей версии (CAS).
DO $$
DECLARE
  state jsonb := jsonb_build_object('kind', 'brewmate-pairing-v1', 'hostDigest', repeat('h', 64),
    'snapshot', '{}'::jsonb, 'updatedAt', '2026-01-01T00:00:00.000Z', 'expiresAt', 9999999999999, 'createdAt', 1);
  version bigint;
BEGIN
  IF public.bm_pairing_v1_create('qa-pairing-token', 'qa-admission-4', repeat('e', 32), state) IS NOT TRUE THEN
    RAISE EXCEPTION 'TEST_FAILED: create failed';
  END IF;
  -- Повтор той же сессии с теми же host-credentials и payload — идемпотентен.
  IF public.bm_pairing_v1_create('qa-pairing-token', 'qa-admission-4', repeat('e', 32), state) IS NOT TRUE THEN
    RAISE EXCEPTION 'TEST_FAILED: idempotent replay failed';
  END IF;
  -- Повтор с другим payload — общий конфликт, сессия не раскрывается.
  BEGIN
    PERFORM public.bm_pairing_v1_create('qa-pairing-token', 'qa-admission-4', repeat('e', 32),
      jsonb_build_object('kind', 'brewmate-pairing-v1', 'hostDigest', repeat('h', 64),
        'snapshot', jsonb_build_object('changed', true), 'updatedAt', '2026-01-01T00:00:00.000Z',
        'expiresAt', 9999999999999, 'createdAt', 1));
    RAISE EXCEPTION 'TEST_FAILED: foreign payload replay was accepted';
  EXCEPTION WHEN SQLSTATE '23505' THEN NULL;
  END;
  -- Повтор с другими host-credentials — тот же общий конфликт.
  BEGIN
    PERFORM public.bm_pairing_v1_create('qa-pairing-token', 'qa-admission-4', repeat('e', 32),
      jsonb_build_object('kind', 'brewmate-pairing-v1', 'hostDigest', repeat('x', 64),
        'snapshot', '{}'::jsonb, 'updatedAt', '2026-01-01T00:00:00.000Z',
        'expiresAt', 9999999999999, 'createdAt', 1));
    RAISE EXCEPTION 'TEST_FAILED: foreign host replay was accepted';
  EXCEPTION WHEN SQLSTATE '23505' THEN NULL;
  END;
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

-- Допуски: отсутствие, неведомый токен, отказ валидации не сжигают допуск;
-- повтор с другим host или payload той же сессии — общий конфликт.
DO $$
DECLARE
  state jsonb := jsonb_build_object('kind', 'brewmate-pairing-v1', 'hostDigest', repeat('h', 64),
    'snapshot', '{}'::jsonb, 'updatedAt', '2026-01-01T00:00:00.000Z', 'expiresAt', 9999999999999, 'createdAt', 1);
  invalid jsonb := jsonb_build_object('kind', 'other-kind', 'snapshot', '{}'::jsonb);
BEGIN
  BEGIN
    PERFORM public.bm_pairing_v1_create('qa-pairing-token', NULL, repeat('f', 32), state);
    RAISE EXCEPTION 'TEST_FAILED: missing admission accepted';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;
  BEGIN
    PERFORM public.bm_pairing_v1_create('qa-pairing-token', 'qa-unknown-admission', repeat('f', 32), state);
    RAISE EXCEPTION 'TEST_FAILED: unknown admission accepted';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;
  -- Отказ валидации происходит до расхода допуска.
  BEGIN
    PERFORM public.bm_pairing_v1_create('qa-pairing-token', 'qa-admission-5', repeat('f', 32), invalid);
    RAISE EXCEPTION 'TEST_FAILED: invalid state accepted';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;
  IF public.bm_pairing_v1_create('qa-pairing-token', 'qa-admission-5', repeat('f', 32), state) IS NOT TRUE THEN
    RAISE EXCEPTION 'TEST_FAILED: admission burned on validation refusal';
  END IF;
  -- Повтор с другим host — общий конфликт без раскрытия сессии.
  BEGIN
    PERFORM public.bm_pairing_v1_create('qa-pairing-token', 'qa-admission-5', repeat('f', 32),
      jsonb_build_object('kind', 'brewmate-pairing-v1', 'hostDigest', repeat('x', 64),
        'snapshot', '{}'::jsonb, 'updatedAt', '2026-01-01T00:00:00.000Z',
        'expiresAt', 9999999999999, 'createdAt', 1));
    RAISE EXCEPTION 'TEST_FAILED: foreign host replay accepted';
  EXCEPTION WHEN SQLSTATE '23505' THEN NULL;
  END;
  -- Повтор с другим payload — тот же общий конфликт.
  BEGIN
    PERFORM public.bm_pairing_v1_create('qa-pairing-token', 'qa-admission-5', repeat('f', 32),
      jsonb_build_object('kind', 'brewmate-pairing-v1', 'hostDigest', repeat('h', 64),
        'snapshot', jsonb_build_object('changed', true), 'updatedAt', '2026-01-01T00:00:00.000Z',
        'expiresAt', 9999999999999, 'createdAt', 1));
    RAISE EXCEPTION 'TEST_FAILED: foreign payload replay accepted';
  EXCEPTION WHEN SQLSTATE '23505' THEN NULL;
  END;
END;
$$;

-- An expired/current-after-CAS state cannot be reported as original publication.
DO $$
DECLARE
  state jsonb;
BEGIN
  SELECT s.state INTO state FROM bm_pairing_v1.sessions s WHERE id = repeat('e', 32);
  BEGIN
    PERFORM public.bm_pairing_v1_create('qa-pairing-token', 'qa-admission-4', repeat('e', 32), state);
    RAISE EXCEPTION 'TEST_FAILED: version>0 accepted as original replay';
  EXCEPTION WHEN SQLSTATE '23505' THEN NULL;
  END;
  SELECT s.state INTO state FROM bm_pairing_v1.sessions s WHERE id = repeat('f', 32);
  UPDATE bm_pairing_v1.sessions s SET state = jsonb_set(s.state, '{expiresAt}', '1') WHERE s.id = repeat('f',32);
  BEGIN
    PERFORM public.bm_pairing_v1_create('qa-pairing-token', 'qa-admission-5', repeat('f',32), state);
    RAISE EXCEPTION 'TEST_FAILED: expired row accepted as replay';
  EXCEPTION WHEN SQLSTATE '23505' THEN NULL;
  END;
END;
$$;

-- Prove that even an insert suppressed after admission consumption rolls back
-- the consumption. This trigger is confined to the rolled-back QA transaction.
CREATE FUNCTION bm_pairing_v1.qa_skip_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id = repeat('7',32) THEN RETURN NULL; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER qa_skip_insert BEFORE INSERT ON bm_pairing_v1.sessions
FOR EACH ROW EXECUTE FUNCTION bm_pairing_v1.qa_skip_insert();
DO $$
DECLARE
  state jsonb := jsonb_build_object('kind', 'brewmate-pairing-v1', 'hostDigest', repeat('h', 64),
    'snapshot', '{}'::jsonb, 'updatedAt', '2026-01-01T00:00:00.000Z', 'expiresAt', 9999999999999, 'createdAt', 1);
BEGIN
  BEGIN
    PERFORM public.bm_pairing_v1_create('qa-pairing-token', 'qa-admission-6', repeat('7',32), state);
    RAISE EXCEPTION 'TEST_FAILED: suppressed insert accepted';
  EXCEPTION WHEN SQLSTATE '23505' THEN NULL;
  END;
  IF EXISTS (SELECT 1 FROM bm_pairing_v1.admissions WHERE token_digest = encode(sha256(convert_to('qa-admission-6','UTF8')), 'hex') AND used_at IS NOT NULL) THEN
    RAISE EXCEPTION 'TEST_FAILED: admission burned after suppressed insert';
  END IF;
END;
$$;
DROP TRIGGER qa_skip_insert ON bm_pairing_v1.sessions;
DROP FUNCTION bm_pairing_v1.qa_skip_insert();
DO $$
BEGIN
  IF public.bm_pairing_v1_create('qa-pairing-token','qa-admission-6',repeat('7',32),
    jsonb_build_object('kind','brewmate-pairing-v1','hostDigest',repeat('h',64),
    'snapshot','{}'::jsonb,'updatedAt','2026-01-01T00:00:00.000Z','expiresAt',9999999999999,
    'createdAt',1)) IS NOT TRUE THEN
    RAISE EXCEPTION 'TEST_FAILED: admission could not be reused after rolled-back insert';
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
