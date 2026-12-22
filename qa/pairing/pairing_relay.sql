-- Relay-хранилище одноразового QR-обмена журналом на существующем PostgreSQL.
--
-- ВАЖНО: это QA/пилотный SQL для #427, он лежит вне production-каталога
-- supabase/migrations намеренно. Он НЕ применялся к production и не должен
-- применяться без отдельного решения о hosted relay. Проверяется только на чистой
-- локальной/QA-базе (psql -f qa/pairing/pairing_relay.sql).
--
-- Доступ: у anon и authenticated нет ни таблицы, ни функций. Relay-сервер вызывает
-- функции ключом service_role. Прямых SELECT/INSERT/UPDATE/DELETE по таблице нет
-- даже у service_role: только SECURITY DEFINER RPC. Политик RLS нет, поэтому при
-- случайной выдаче грантов строки всё равно не видны.
--
-- CAS атомарен на уровне БД: pairing_replace делает один UPDATE ... WHERE version =
-- p_version, поэтому два независимых процесса не могут оба записать версию N+1.

BEGIN;

CREATE TABLE IF NOT EXISTS public.pairing (
  id text PRIMARY KEY,
  version bigint NOT NULL DEFAULT 0,
  state jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pairing_id_format CHECK (id ~ '^[a-f0-9]{32}$'),
  CONSTRAINT pairing_version_nonnegative CHECK (version >= 0)
);

ALTER TABLE public.pairing ENABLE ROW LEVEL SECURITY;
-- Политик намеренно нет: доступ только через SECURITY DEFINER функции ниже.
REVOKE ALL ON TABLE public.pairing FROM anon, authenticated, service_role;

-- Форма состояния и верхняя граница объёма проверяются до записи.
CREATE OR REPLACE FUNCTION public.pairing_valid_state(p_state jsonb)
RETURNS void
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog
AS $function$
BEGIN
  IF p_state IS NULL OR jsonb_typeof(p_state) <> 'object' THEN
    RAISE EXCEPTION 'pairing state must be an object' USING ERRCODE = '22023';
  END IF;
  IF p_state->>'kind' IS DISTINCT FROM 'brewmate-pairing-v1' THEN
    RAISE EXCEPTION 'unexpected pairing state kind' USING ERRCODE = '22023';
  END IF;
  IF p_state->>'expiresAt' IS NULL OR (p_state->>'expiresAt') !~ '^[0-9]{1,18}$' THEN
    RAISE EXCEPTION 'pairing state needs a numeric expiresAt' USING ERRCODE = '22023';
  END IF;
  IF p_state->'snapshot' IS NULL OR jsonb_typeof(p_state->'snapshot') <> 'object' THEN
    RAISE EXCEPTION 'pairing state needs an object snapshot' USING ERRCODE = '22023';
  END IF;
  -- Тот же предел, что в сервисе и HTTP-границе: 8 МиБ на снимок.
  IF pg_column_size(p_state->'snapshot') > 8 * 1024 * 1024 THEN
    RAISE EXCEPTION 'pairing snapshot is too large' USING ERRCODE = '54000';
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.pairing_read(p_id text)
RETURNS TABLE (version bigint, state jsonb)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
  SELECT p.version, p.state
  FROM public.pairing p
  WHERE p.id = p_id AND p_id ~ '^[a-f0-9]{32}$';
$function$;

CREATE OR REPLACE FUNCTION public.pairing_create(p_id text, p_state jsonb)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
BEGIN
  IF p_id !~ '^[a-f0-9]{32}$' THEN
    RAISE EXCEPTION 'invalid pairing id' USING ERRCODE = '22023';
  END IF;
  PERFORM public.pairing_valid_state(p_state);
  INSERT INTO public.pairing (id, version, state) VALUES (p_id, 0, p_state)
  ON CONFLICT (id) DO NOTHING;
  RETURN FOUND;
END;
$function$;

CREATE OR REPLACE FUNCTION public.pairing_replace(p_id text, p_version bigint, p_state jsonb)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
BEGIN
  IF p_id !~ '^[a-f0-9]{32}$' OR p_version IS NULL OR p_version < 0 THEN
    RAISE EXCEPTION 'invalid pairing version request' USING ERRCODE = '22023';
  END IF;
  PERFORM public.pairing_valid_state(p_state);
  UPDATE public.pairing
  SET version = version + 1, state = p_state
  WHERE id = p_id AND version = p_version;
  RETURN FOUND;
END;
$function$;

-- TTL: истёкшие строки удаляются при очистке. Строка с испорченным expiresAt
-- удаляется по возрасту, чтобы не храниться бессрочно.
CREATE OR REPLACE FUNCTION public.pairing_sweep()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
DECLARE
  removed integer;
  now_ms bigint := (EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::bigint;
BEGIN
  DELETE FROM public.pairing
  WHERE (
      jsonb_typeof(state) = 'object'
      AND (state->>'expiresAt') ~ '^[0-9]{1,18}$'
      AND (state->>'expiresAt')::bigint <= now_ms
    ) OR (
      (
        jsonb_typeof(state) <> 'object'
        OR (state->>'expiresAt') IS NULL
        OR (state->>'expiresAt') !~ '^[0-9]{1,18}$'
      )
      AND created_at < clock_timestamp() - interval '24 hours'
    );
  GET DIAGNOSTICS removed = ROW_COUNT;
  RETURN removed;
END;
$function$;

REVOKE ALL ON FUNCTION public.pairing_valid_state(jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pairing_read(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pairing_create(text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pairing_replace(text, bigint, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pairing_sweep() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.pairing_read(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.pairing_create(text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.pairing_replace(text, bigint, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.pairing_sweep() TO service_role;

COMMIT;
