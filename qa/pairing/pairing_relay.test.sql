-- Проверки QA-SQL relay на одноразовой базе. Запуск:
--   psql -v ON_ERROR_STOP=1 -U postgres -d brewmate -f qa/pairing/pairing_relay.test.sql
-- Всё выполняется в транзакции и откатывается: база остаётся чистой.

\set ON_ERROR_STOP on
BEGIN;

DO $$
BEGIN
  IF has_table_privilege('anon', 'public.pairing', 'SELECT')
     OR has_table_privilege('authenticated', 'public.pairing', 'SELECT')
     OR has_table_privilege('service_role', 'public.pairing', 'SELECT') THEN
    RAISE EXCEPTION 'TEST_FAILED: direct table access is granted';
  END IF;
  IF has_function_privilege('anon', 'public.pairing_read(text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.pairing_read(text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'TEST_FAILED: anon/authenticated can execute pairing_read';
  END IF;
  IF NOT has_function_privilege('service_role', 'public.pairing_read(text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'TEST_FAILED: service_role cannot execute pairing_read';
  END IF;
  IF has_function_privilege('service_role', 'public.pairing_valid_state(jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'TEST_FAILED: service_role can execute the internal validator';
  END IF;
  IF (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.pairing'::regclass) IS NOT TRUE THEN
    RAISE EXCEPTION 'TEST_FAILED: RLS is not enabled';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'pairing') THEN
    RAISE EXCEPTION 'TEST_FAILED: pairing must have no RLS policy';
  END IF;
END;
$$;

-- Даже случайно выданный грант не открывает строки: политик нет.
INSERT INTO public.pairing (id, state)
VALUES (repeat('a', 32), jsonb_build_object('kind', 'brewmate-pairing-v1', 'expiresAt', 9999999999999, 'snapshot', '{}'::jsonb));
GRANT SELECT ON public.pairing TO anon;
SET LOCAL ROLE anon;
DO $$
BEGIN
  IF (SELECT count(*) FROM public.pairing) <> 0 THEN
    RAISE EXCEPTION 'TEST_FAILED: RLS exposed pairing rows to anon';
  END IF;
END;
$$;
RESET ROLE;

-- TTL и повреждённые строки не остаются навсегда.
INSERT INTO public.pairing (id, version, state, created_at) VALUES
  (repeat('1', 32), 0, jsonb_build_object('kind', 'brewmate-pairing-v1', 'expiresAt', 1, 'snapshot', '{}'::jsonb), now()),
  (repeat('2', 32), 0, '{"broken":true}'::jsonb, now() - interval '25 hours'),
  (repeat('3', 32), 0, jsonb_build_object('expiresAt', '99999999999999999999'), now() - interval '25 hours'),
  (repeat('4', 32), 0, '[]'::jsonb, now() - interval '25 hours');
SELECT public.pairing_sweep();
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.pairing
    WHERE id IN (repeat('1', 32), repeat('2', 32), repeat('3', 32), repeat('4', 32))
  ) THEN
    RAISE EXCEPTION 'TEST_FAILED: sweep left expired or corrupt rows';
  END IF;
END;
$$;

-- Объём ограничен на уровне функции записи.
DO $$
BEGIN
  BEGIN
    PERFORM public.pairing_create(
      repeat('5', 32),
      jsonb_build_object(
        'kind', 'brewmate-pairing-v1', 'expiresAt', 9999999999999,
        'snapshot', jsonb_build_object('big', repeat('y', 9 * 1024 * 1024))
      )
    );
    RAISE EXCEPTION 'oversized snapshot accepted';
  EXCEPTION WHEN SQLSTATE '54000' THEN NULL;
  END;
END;
$$;

-- Уникальность первичного создания и отказ устаревшей версии (CAS).
DO $$
DECLARE
  version bigint;
BEGIN
  IF public.pairing_create(repeat('6', 32), jsonb_build_object('kind', 'brewmate-pairing-v1', 'expiresAt', 9999999999999, 'snapshot', '{}'::jsonb)) IS NOT TRUE THEN
    RAISE EXCEPTION 'TEST_FAILED: first create failed';
  END IF;
  IF public.pairing_create(repeat('6', 32), jsonb_build_object('kind', 'brewmate-pairing-v1', 'expiresAt', 9999999999999, 'snapshot', '{}'::jsonb)) IS NOT FALSE THEN
    RAISE EXCEPTION 'TEST_FAILED: duplicate create was accepted';
  END IF;
  IF public.pairing_replace(repeat('6', 32), 0, jsonb_build_object('kind', 'brewmate-pairing-v1', 'expiresAt', 9999999999999, 'snapshot', '{}'::jsonb)) IS NOT TRUE THEN
    RAISE EXCEPTION 'TEST_FAILED: first replace failed';
  END IF;
  IF public.pairing_replace(repeat('6', 32), 0, jsonb_build_object('kind', 'brewmate-pairing-v1', 'expiresAt', 9999999999999, 'snapshot', '{}'::jsonb)) IS NOT FALSE THEN
    RAISE EXCEPTION 'TEST_FAILED: stale replace won';
  END IF;
  SELECT p.version INTO version FROM public.pairing p WHERE p.id = repeat('6', 32);
  IF version <> 1 THEN
    RAISE EXCEPTION 'TEST_FAILED: version % after one replace', version;
  END IF;
END;
$$;

ROLLBACK;
