-- Relay-хранилище одноразового QR-обмена журналом.
--
-- ВАЖНО: QA/пилотный SQL для #427. Он не применялся к production и не должен
-- применяться к облачной базе без отдельного решения. Проверяется в изолированном
-- Docker CI (GitHub Actions). Подходит и для отдельной схемы в уже существующем
-- бесплатном Supabase-проекте (например, cupping preview), без третьего проекта.
--
-- Изоляция и доступ:
--   * данные лежат в отдельной схеме bm_pairing_v1, у anon/authenticated нет к ней доступа;
--   * публичная поверхность — четыре SECURITY DEFINER функции public.bm_pairing_v1_*;
--   * каждая функция требует серверный RPC-токен, digest которого хранится в
--     bm_pairing_v1.access; токен есть только в серверном окружении;
--   * прямой SELECT/INSERT/UPDATE/DELETE по таблице запрещён всем, кроме владельца.
--
-- Общие лимиты (атомарные между serverless-инстансами):
--   * bm_pairing_v1.limits: max_sessions (по умолчанию 32), max_bytes (64 МиБ);
--   * pg_advisory_xact_lock сериализует проверку квоты в create/replace/sweep,
--     поэтому два инстанса не могут вместе превысить лимит.

BEGIN;

CREATE SCHEMA IF NOT EXISTS bm_pairing_v1;
REVOKE ALL ON SCHEMA bm_pairing_v1 FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS bm_pairing_v1.sessions (
  id text PRIMARY KEY,
  version bigint NOT NULL DEFAULT 0,
  state jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pairing_id_format CHECK (id ~ '^[a-f0-9]{32}$'),
  CONSTRAINT pairing_version_nonnegative CHECK (version >= 0)
);

CREATE TABLE IF NOT EXISTS bm_pairing_v1.access (
  token_digest text PRIMARY KEY,
  CONSTRAINT pairing_token_digest_format CHECK (token_digest ~ '^[a-f0-9]{64}$')
);

-- Одноразовые допуски к созданию сессий. Хранятся только digest; сам токен
-- получает только ведущий (хост) внеполосно, гость получает только QR.
-- Отдельной публичной admit RPC нет: расход допуска выполняется внутри
-- существующей create RPC в одной транзакции под тем же advisory lock.
CREATE TABLE IF NOT EXISTS bm_pairing_v1.admissions (
  token_digest text PRIMARY KEY,
  used_at timestamptz,
  CONSTRAINT pairing_admission_digest_format CHECK (token_digest ~ '^[a-f0-9]{64}$')
);

CREATE TABLE IF NOT EXISTS bm_pairing_v1.limits (
  id integer PRIMARY KEY CHECK (id = 1),
  max_sessions integer NOT NULL CHECK (max_sessions > 0),
  max_bytes bigint NOT NULL CHECK (max_bytes > 0)
);
INSERT INTO bm_pairing_v1.limits (id, max_sessions, max_bytes)
VALUES (1, 32, 64 * 1024 * 1024)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE bm_pairing_v1.sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE bm_pairing_v1.access ENABLE ROW LEVEL SECURITY;
ALTER TABLE bm_pairing_v1.limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE bm_pairing_v1.admissions ENABLE ROW LEVEL SECURITY;
-- Политик намеренно нет: при случайной выдаче грантов строки всё равно не видны.
REVOKE ALL ON TABLE bm_pairing_v1.sessions, bm_pairing_v1.access, bm_pairing_v1.limits,
  bm_pairing_v1.admissions FROM anon, authenticated, service_role;

-- Проверка серверного токена. Вызывается только внутри SECURITY DEFINER функций.
CREATE OR REPLACE FUNCTION public.bm_pairing_v1_authorized(p_token text)
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
BEGIN
  IF p_token IS NULL OR NOT EXISTS (
    SELECT 1 FROM bm_pairing_v1.access a
    WHERE a.token_digest = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
  ) THEN
    RAISE EXCEPTION 'pairing access denied' USING ERRCODE = '42501';
  END IF;
END;
$function$;

-- Форма состояния и верхняя граница одного снимка проверяются до записи.
CREATE OR REPLACE FUNCTION public.bm_pairing_v1_valid_state(p_state jsonb)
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

CREATE OR REPLACE FUNCTION public.bm_pairing_v1_read(p_token text, p_id text)
RETURNS TABLE (version bigint, state jsonb)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
BEGIN
  PERFORM public.bm_pairing_v1_authorized(p_token);
  IF p_id !~ '^[a-f0-9]{32}$' THEN RETURN; END IF;
  RETURN QUERY SELECT s.version, s.state FROM bm_pairing_v1.sessions s WHERE s.id = p_id;
END;
$function$;

-- Создание сессии требует одноразовый серверный допуск (p_admission). Расход
-- допуска и вставка строки — ОДНА транзакция под тем же advisory lock: отдельной
-- публичной admit RPC нет. Повтор после потерянного ответа разрешён только той же
-- сессии с совпадающими host-credentials и исходным payload; чужая сессия не
-- раскрывается (общий конфликт 23505 без деталей). Отказ квоты или валидации
-- происходит ДО расхода допуска, поэтому допуск не сгорает.
DROP FUNCTION IF EXISTS public.bm_pairing_v1_create(text, text, jsonb);
CREATE OR REPLACE FUNCTION public.bm_pairing_v1_create(p_token text, p_admission text, p_id text, p_state jsonb)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
DECLARE
  limits bm_pairing_v1.limits%ROWTYPE;
  now_ms bigint;
  active integer;
  used bigint;
  existing bm_pairing_v1.sessions%ROWTYPE;
  admission_digest text;
BEGIN
  PERFORM public.bm_pairing_v1_authorized(p_token);
  IF p_id IS NULL OR p_id !~ '^[a-f0-9]{32}$' THEN
    RAISE EXCEPTION 'invalid pairing id' USING ERRCODE = '22023';
  END IF;
  PERFORM public.bm_pairing_v1_valid_state(p_state);
  -- Одна точка сериализации квоты и расхода допуска для всех инстансов.
  PERFORM pg_advisory_xact_lock(734005427);
  -- The lock wait may cross expiry; evaluate TTL at the serialized operation.
  now_ms := (EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::bigint;
  SELECT * INTO existing FROM bm_pairing_v1.sessions s WHERE s.id = p_id;
  IF FOUND THEN
    -- Повтор той же сессии с теми же host-credentials и исходным payload:
    -- идемпотентно, допуск повторно не расходуется и не проверяется.
    IF existing.version = 0
       AND (CASE WHEN (existing.state->>'expiresAt') ~ '^[0-9]{1,18}$'
                THEN (existing.state->>'expiresAt')::bigint > now_ms
                ELSE false END)
       AND existing.state->>'hostDigest' = p_state->>'hostDigest'
       AND existing.state->'snapshot' = p_state->'snapshot'
       AND existing.state->>'updatedAt' = p_state->>'updatedAt' THEN
      RETURN true;
    END IF;
    -- Чужая или изменённая сессия: общий конфликт, без раскрытия деталей.
    RAISE EXCEPTION 'pairing session conflict' USING ERRCODE = '23505';
  END IF;
  IF p_admission IS NULL THEN
    RAISE EXCEPTION 'pairing admission required' USING ERRCODE = '42501';
  END IF;
  admission_digest := encode(sha256(convert_to(p_admission, 'UTF8')), 'hex');
  IF NOT EXISTS (SELECT 1 FROM bm_pairing_v1.admissions a WHERE a.token_digest = admission_digest) THEN
    RAISE EXCEPTION 'pairing admission required' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM bm_pairing_v1.admissions a
             WHERE a.token_digest = admission_digest AND a.used_at IS NOT NULL) THEN
    RAISE EXCEPTION 'pairing admission already used' USING ERRCODE = '42501';
  END IF;
  DELETE FROM bm_pairing_v1.sessions s
  WHERE (
      jsonb_typeof(s.state) = 'object'
      AND (s.state->>'expiresAt') ~ '^[0-9]{1,18}$'
      AND (s.state->>'expiresAt')::bigint <= now_ms
    ) OR (
      (
        jsonb_typeof(s.state) <> 'object'
        OR (s.state->>'expiresAt') IS NULL
        OR (s.state->>'expiresAt') !~ '^[0-9]{1,18}$'
      )
      AND s.created_at < clock_timestamp() - interval '24 hours'
    );
  SELECT * INTO limits FROM bm_pairing_v1.limits WHERE id = 1;
  SELECT count(*), COALESCE(sum(pg_column_size(s.state)), 0) INTO active, used FROM bm_pairing_v1.sessions s;
  IF active >= limits.max_sessions THEN
    RAISE EXCEPTION 'pairing session limit reached' USING ERRCODE = '54000';
  END IF;
  IF used + pg_column_size(p_state) > limits.max_bytes THEN
    RAISE EXCEPTION 'pairing storage limit reached' USING ERRCODE = '54000';
  END IF;
  -- Расход допуска и создание сессии — в одной транзакции под lock.
  UPDATE bm_pairing_v1.admissions a SET used_at = clock_timestamp()
  WHERE a.token_digest = admission_digest AND a.used_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'pairing admission already used' USING ERRCODE = '42501';
  END IF;
  -- A uniqueness conflict must abort the transaction and roll back consumption.
  INSERT INTO bm_pairing_v1.sessions (id, version, state) VALUES (p_id, 0, p_state);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'pairing session conflict' USING ERRCODE = '23505';
  END IF;
  RETURN true;
END;
$function$;

CREATE OR REPLACE FUNCTION public.bm_pairing_v1_replace(p_token text, p_id text, p_version bigint, p_state jsonb)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
DECLARE
  limits bm_pairing_v1.limits%ROWTYPE;
  previous bigint;
  used bigint;
BEGIN
  PERFORM public.bm_pairing_v1_authorized(p_token);
  IF p_id !~ '^[a-f0-9]{32}$' OR p_version IS NULL OR p_version < 0 THEN
    RAISE EXCEPTION 'invalid pairing version request' USING ERRCODE = '22023';
  END IF;
  PERFORM public.bm_pairing_v1_valid_state(p_state);
  PERFORM pg_advisory_xact_lock(734005427);
  SELECT pg_column_size(s.state) INTO previous FROM bm_pairing_v1.sessions s WHERE s.id = p_id;
  IF NOT FOUND THEN RETURN false; END IF;
  IF pg_column_size(p_state) > previous THEN
    SELECT * INTO limits FROM bm_pairing_v1.limits WHERE id = 1;
    SELECT COALESCE(sum(pg_column_size(s.state)), 0) INTO used FROM bm_pairing_v1.sessions s;
    IF used - previous + pg_column_size(p_state) > limits.max_bytes THEN
      RAISE EXCEPTION 'pairing storage limit reached' USING ERRCODE = '54000';
    END IF;
  END IF;
  UPDATE bm_pairing_v1.sessions s
  SET version = s.version + 1, state = p_state
  WHERE s.id = p_id AND s.version = p_version;
  RETURN FOUND;
END;
$function$;

CREATE OR REPLACE FUNCTION public.bm_pairing_v1_sweep(p_token text)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
DECLARE
  removed integer;
  now_ms bigint;
BEGIN
  PERFORM public.bm_pairing_v1_authorized(p_token);
  PERFORM pg_advisory_xact_lock(734005427);
  now_ms := (EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::bigint;
  DELETE FROM bm_pairing_v1.sessions s
  WHERE (
      jsonb_typeof(s.state) = 'object'
      AND (s.state->>'expiresAt') ~ '^[0-9]{1,18}$'
      AND (s.state->>'expiresAt')::bigint <= now_ms
    ) OR (
      (
        jsonb_typeof(s.state) <> 'object'
        OR (s.state->>'expiresAt') IS NULL
        OR (s.state->>'expiresAt') !~ '^[0-9]{1,18}$'
      )
      AND s.created_at < clock_timestamp() - interval '24 hours'
    );
  GET DIAGNOSTICS removed = ROW_COUNT;
  RETURN removed;
END;
$function$;

REVOKE ALL ON FUNCTION public.bm_pairing_v1_authorized(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.bm_pairing_v1_valid_state(jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.bm_pairing_v1_read(text, text) FROM PUBLIC, authenticated, service_role;
REVOKE ALL ON FUNCTION public.bm_pairing_v1_create(text, text, text, jsonb) FROM PUBLIC, authenticated, service_role;
REVOKE ALL ON FUNCTION public.bm_pairing_v1_replace(text, text, bigint, jsonb) FROM PUBLIC, authenticated, service_role;
REVOKE ALL ON FUNCTION public.bm_pairing_v1_sweep(text) FROM PUBLIC, authenticated, service_role;

-- Единственная роль, которой разрешён вход, — anon с серверным токеном.
GRANT EXECUTE ON FUNCTION public.bm_pairing_v1_read(text, text) TO anon;
GRANT EXECUTE ON FUNCTION public.bm_pairing_v1_create(text, text, text, jsonb) TO anon;
GRANT EXECUTE ON FUNCTION public.bm_pairing_v1_replace(text, text, bigint, jsonb) TO anon;
GRANT EXECUTE ON FUNCTION public.bm_pairing_v1_sweep(text) TO anon;

COMMIT;
