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
secret=$(openssl rand -hex 32)
auth=$(docker run -d --name bm-host-auth --network bm-host-qa -p 127.0.0.1:54991:9999 \
 -e GOTRUE_API_HOST=0.0.0.0 -e GOTRUE_API_PORT=9999 -e API_EXTERNAL_URL=http://127.0.0.1:54991 \
 -e GOTRUE_DB_DRIVER=postgres -e GOTRUE_DB_DATABASE_URL='postgres://postgres@bm-host-db:5432/postgres?search_path=auth&sslmode=disable' \
 -e GOTRUE_SITE_URL=http://127.0.0.1:4197 -e GOTRUE_JWT_SECRET="$secret" \
 -e GOTRUE_JWT_AUD=authenticated -e GOTRUE_JWT_DEFAULT_GROUP_NAME=authenticated \
 -e GOTRUE_EXTERNAL_EMAIL_ENABLED=true -e GOTRUE_MAILER_AUTOCONFIRM=false -e GOTRUE_DISABLE_SIGNUP=true supabase/gotrue:v2.180.0)
curl -fsS --retry 30 --retry-delay 1 --retry-all-errors http://127.0.0.1:54991/health >/dev/null
cat experiments/cupping-room/{deployment-storage,host-accounts,host-self-service}.sql - <<'SQL' | docker exec -i "$db" psql -v ON_ERROR_STOP=1 -U postgres
insert into bm_cupping_v1.access values (encode(sha256(convert_to(repeat('ab',32),'UTF8')),'hex'));
SQL
host_id=$(BM_TEST_SECRET="$secret" node qa/room-cva/provision-host.mjs)
unset secret
docker exec -i "$db" psql -v ON_ERROR_STOP=1 -v host_id="$host_id" -U postgres <<'SQL'
insert into bm_cupping_v1.hosts(user_id, expires_at)
values (:'host_id'::uuid, now() + interval '14 days')
on conflict (user_id) do update set expires_at=excluded.expires_at, revoked_at=null;
SQL
docker exec -i "$db" psql -v ON_ERROR_STOP=1 -U postgres < qa/room-cva/host-security.sql
docker exec -i "$db" psql -v ON_ERROR_STOP=1 -U postgres < qa/room-cva/host-self-service-security.sql
BM_HOST_TEST_DB="$db" bash qa/room-cva/host-self-service-concurrency.sh
rest=$(docker run -d --network bm-host-qa -p 127.0.0.1:54992:3000 \
  -e PGRST_DB_URI=postgres://postgres@bm-host-db:5432/postgres -e PGRST_DB_ANON_ROLE=anon postgrest/postgrest:v12.2.12)
curl -fsS --retry 30 --retry-delay 1 --retry-all-errors http://127.0.0.1:54992/ >/dev/null
export BM_HOST_TEST_DB="$db"
npx playwright test -c playwright.room-host.config.ts "$@"
BM_HOST_TEST_CODE_ONLY=1 npx playwright test -c playwright.room-host.config.ts "$@"

# Verify the separate Preview namespace on this same *disposable* PostgreSQL,
# after both legacy host/browser suites. Existing rooms, grants and RPCs are
# witnessed byte-for-byte; no production access or credentials are involved.
legacy_witness() {
  docker exec -i "$db" psql -At -v ON_ERROR_STOP=1 -U postgres <<'SQL'
select md5(coalesce(string_agg(proname||pg_get_functiondef(oid)||coalesce(proacl::text,''), E'\n' order by proname),'')) from pg_proc where proname like 'bm_cupping_v1_%';
select md5(coalesce(jsonb_agg(to_jsonb(r) order by r.id)::text,'')) from bm_cupping_v1.rooms r;
select md5(coalesce(jsonb_agg(to_jsonb(h) order by h.user_id)::text,'')) from bm_cupping_v1.hosts h;
select md5(coalesce(jsonb_agg(to_jsonb(a) order by a.digest)::text,'')) from bm_cupping_v1.access a;
select md5(coalesce(jsonb_agg(to_jsonb(o) order by o.digest)::text,'')) from bm_cupping_v1.organizers o;
select md5(coalesce(jsonb_agg(to_jsonb(r) order by r.subject_digest)::text,'')) from bm_cupping_v1.host_google_revocations r;
select md5(coalesce(nspacl::text,'')) from pg_namespace where nspname='bm_cupping_v1';
select md5(coalesce(string_agg(relname||coalesce(relacl::text,'')||relrowsecurity::text,E'\n' order by relname),'')) from pg_class where relnamespace=(select oid from pg_namespace where nspname='bm_cupping_v1') and relkind='r';
SQL
}
legacy_before=$(legacy_witness)
node experiments/cupping-room/preview-host-sql.mjs | docker exec -i "$db" psql -v ON_ERROR_STOP=1 -U postgres
# The test uses the same synthetic Auth subject, not a copied production grant.
docker exec -i "$db" psql -v ON_ERROR_STOP=1 -v host_id="$host_id" -U postgres < qa/room-cva/preview-host-isolation.pg.sql
[[ "$legacy_before" = "$(legacy_witness)" ]] || { echo 'Preview changed legacy room database witness' >&2; exit 1; }
echo 'Preview namespace isolation on PostgreSQL PASS'
