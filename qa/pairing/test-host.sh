#!/usr/bin/env bash
# Isolated PostgreSQL + PostgREST for the pairing relay DB tests.
# Run from the repository root. Requires Docker; no production database is used.
set -euo pipefail

JWT_SECRET='ci-only-postgrest-jwt-secret-long-enough-1234567890'
suffix="${GITHUB_RUN_ID:-local}-$$"
network="brewmate-pairing-$suffix"
db_container="brewmate-pairing-db-$suffix"
api_container="brewmate-pairing-api-$suffix"

cleanup() {
  local exit_code=$?
  if [[ "$exit_code" -ne 0 ]]; then
    docker logs "$api_container" >&2 2>/dev/null || true
    docker logs "$db_container" >&2 2>/dev/null || true
  fi
  docker rm -f "$api_container" "$db_container" >/dev/null 2>&1 || true
  docker network rm "$network" >/dev/null 2>&1 || true
  return "$exit_code"
}
trap cleanup EXIT

docker network create "$network" >/dev/null

docker run --detach --name "$db_container" --network "$network" \
  --env POSTGRES_USER=postgres \
  --env POSTGRES_PASSWORD=postgres \
  --env POSTGRES_DB=brewmate \
  postgres:17-alpine >/dev/null

ready=0
for _ in $(seq 1 60); do
  if docker exec "$db_container" pg_isready -h 127.0.0.1 -U postgres -d brewmate >/dev/null 2>&1 \
    && docker exec "$db_container" psql -h 127.0.0.1 -q -tAc 'SELECT 1' -U postgres -d brewmate >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 1
done
if [[ "$ready" != 1 ]]; then
  echo 'PostgreSQL did not become ready' >&2
  exit 1
fi

# CI-only roles (anon, authenticated, service_role, authenticator) and defaults.
docker exec -i "$db_container" psql -v ON_ERROR_STOP=1 -U postgres -d brewmate \
  < supabase/tests/integration/postgrest_bootstrap.sql

# Только QA-SQL relay, без production-миграций.
docker exec -i "$db_container" psql -v ON_ERROR_STOP=1 -U postgres -d brewmate \
  < qa/pairing/pairing_relay.sql

# Права, RLS, TTL, повреждённые строки, объём, CAS на уровне базы.
docker exec -i "$db_container" psql -v ON_ERROR_STOP=1 -U postgres -d brewmate \
  < qa/pairing/pairing_relay.test.sql

# Replay starts before TTL but acquires the database lock after TTL.
bash qa/pairing/ttl-race.sh docker exec -i "$db_container" psql -U postgres -d brewmate

# Серверный RPC-токен: digest в базе, сам токен только в окружении.
RPC_TOKEN='qa-only-pairing-rpc-token'
docker exec -i "$db_container" psql -v ON_ERROR_STOP=1 -U postgres -d brewmate \
  -c "INSERT INTO bm_pairing_v1.access(token_digest) VALUES (encode(sha256(convert_to('$RPC_TOKEN','UTF8')),'hex')) ON CONFLICT DO NOTHING"

# Одноразовые допуски к созданию сессий: только digest в базе.
# Токены — 32 hex-символа (сервис валидирует формат); 1..40 — для pg-тестов,
# 41..45 — для race-скриптов.
for n in $(seq 1 45); do
  ADM=$(printf '%032x' "$n")
  docker exec -i "$db_container" psql -v ON_ERROR_STOP=1 -U postgres -d brewmate \
    -c "INSERT INTO bm_pairing_v1.admissions(token_digest) VALUES (encode(sha256(convert_to('$ADM','UTF8')),'hex')) ON CONFLICT DO NOTHING"
done
ADM_CAS=$(printf '%032x' 41)
ADM_Q1=$(printf '%032x' 42)
ADM_Q2=$(printf '%032x' 43)
ADM_Q3=$(printf '%032x' 44)
ADM_RACE=$(printf '%032x' 45)

docker run --detach --name "$api_container" --network "$network" -p 127.0.0.1:3000:3000 \
  --env "PGRST_DB_URI=postgres://authenticator:ci-only-authenticator-password@$db_container:5432/brewmate" \
  --env PGRST_DB_SCHEMAS=public \
  --env PGRST_DB_ANON_ROLE=anon \
  --env "PGRST_JWT_SECRET=$JWT_SECRET" \
  postgrest/postgrest:v14.17 >/dev/null

curl -fsS --retry 30 --retry-delay 1 --retry-all-errors http://127.0.0.1:3000/ >/dev/null

export PGRST_JWT_SECRET="$JWT_SECRET"
export PAIRING_QA_SUPABASE_URL='http://127.0.0.1:3000'
export PAIRING_QA_ANON_KEY="$(node qa/pairing/make-token.mjs anon)"
export PAIRING_QA_AUTHENTICATED_KEY="$(node qa/pairing/make-token.mjs authenticated)"
export PAIRING_QA_RPC_TOKEN="$RPC_TOKEN"

# Пять DB-тестов адаптера: рестарт, два одновременных claim, TTL+sweep,
# отзыв, отказ anon/authenticated.
npx vitest run server/pairingRpcStore.pg.test.ts

# CAS между независимыми OS-процессами: ровно один победитель, версия 1.
node qa/pairing/cas-race.mjs "$PAIRING_QA_SUPABASE_URL" "$PAIRING_QA_ANON_KEY" "$PAIRING_QA_RPC_TOKEN" "$ADM_CAS"

# Одноразовый допуск: два процесса с ОДНИМ допуском — ровно один победитель.
node qa/pairing/admission-race.mjs "$PAIRING_QA_SUPABASE_URL" "$PAIRING_QA_ANON_KEY" "$PAIRING_QA_RPC_TOKEN" "$ADM_RACE"

# Общая квота БД: при max_sessions=1 два процесса создают одновременно.
docker exec -i "$db_container" psql -v ON_ERROR_STOP=1 -U postgres -d brewmate \
  -c 'DELETE FROM bm_pairing_v1.sessions'
docker exec -i "$db_container" psql -v ON_ERROR_STOP=1 -U postgres -d brewmate \
  -c 'UPDATE bm_pairing_v1.limits SET max_sessions = 1 WHERE id = 1'
node qa/pairing/quota-race.mjs "$PAIRING_QA_SUPABASE_URL" "$PAIRING_QA_ANON_KEY" "$PAIRING_QA_RPC_TOKEN" "$ADM_Q1" "$ADM_Q2" "$ADM_Q3"
