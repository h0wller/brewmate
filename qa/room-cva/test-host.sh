#!/usr/bin/env bash
# Run from the repository root with Docker and the Playwright browsers installed.
set -euo pipefail
: "${BM_QA_JSQR:?Set BM_QA_JSQR to the absolute path of jsQR.js}"
docker network create bm-host-qa >/dev/null
cleanup() {
  for id in "${rest:-}" "${auth:-}" "${db:-}"; do
    if [[ -n "$id" ]]; then docker rm -fv "$id" >/dev/null; fi
  done
  docker network rm bm-host-qa >/dev/null
}
trap cleanup EXIT
db=$(docker run -d --name bm-host-db --network bm-host-qa -e POSTGRES_HOST_AUTH_METHOD=trust postgres:16-alpine)
for _ in {1..60}; do
  docker exec "$db" pg_isready -h 127.0.0.1 -U postgres >/dev/null && break
  sleep 1
done
docker exec "$db" psql -v ON_ERROR_STOP=1 -U postgres -c 'create role anon; create role authenticated; create schema auth; create extension pgcrypto;'
auth=$(docker run -d --name bm-host-auth --network bm-host-qa -p 127.0.0.1:54991:9999 \
 -e GOTRUE_API_HOST=0.0.0.0 -e GOTRUE_API_PORT=9999 -e API_EXTERNAL_URL=http://127.0.0.1:54991 \
 -e GOTRUE_DB_DRIVER=postgres -e GOTRUE_DB_DATABASE_URL='postgres://postgres@bm-host-db:5432/postgres?search_path=auth&sslmode=disable' \
 -e GOTRUE_SITE_URL=http://127.0.0.1:4197 -e GOTRUE_JWT_SECRET="$(openssl rand -hex 32)" \
 -e GOTRUE_JWT_AUD=authenticated -e GOTRUE_JWT_DEFAULT_GROUP_NAME=authenticated \
 -e GOTRUE_EXTERNAL_EMAIL_ENABLED=true -e GOTRUE_MAILER_AUTOCONFIRM=true -e GOTRUE_DISABLE_SIGNUP=true supabase/gotrue:v2.180.0)
curl -fsS --retry 30 --retry-delay 1 --retry-all-errors http://127.0.0.1:54991/health >/dev/null
cat experiments/cupping-room/{deployment-storage,host-accounts}.sql - <<'SQL' | docker exec -i "$db" psql -v ON_ERROR_STOP=1 -U postgres
insert into bm_cupping_v1.access values (encode(sha256(convert_to(repeat('ab',32),'UTF8')),'hex'));
insert into bm_cupping_v1.organizers values (encode(sha256(convert_to(repeat('cd',32),'UTF8')),'hex'),now()+interval '1 hour');
insert into auth.users(instance_id,id,aud,role,email,encrypted_password,email_confirmed_at,created_at,updated_at,raw_app_meta_data,raw_user_meta_data,confirmation_token,email_change,email_change_token_new,recovery_token)
select '00000000-0000-0000-0000-000000000000',gen_random_uuid(),'authenticated','authenticated',name||'@example.test',crypt('local-qa-only',gen_salt('bf')),now(),now(),now(),'{"provider":"email","providers":["email"]}','{}','','','',''
from unnest(array['host','denied']) name;
insert into bm_cupping_v1.hosts(user_id,expires_at) select id, now()+interval '1 hour' from auth.users where email='host@example.test';
SQL
rest=$(docker run -d --network bm-host-qa -p 127.0.0.1:54992:3000 \
  -e PGRST_DB_URI=postgres://postgres@bm-host-db:5432/postgres -e PGRST_DB_ANON_ROLE=anon postgrest/postgrest:v12.2.12)
BM_HOST_TEST_DB="$db" npx playwright test -c playwright.room-host.config.ts "$@"
