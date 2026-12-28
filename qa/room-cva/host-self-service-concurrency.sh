#!/usr/bin/env bash
# Real PostgreSQL multi-connection QA, called only by test-host.sh's disposable Docker DB.
set -euo pipefail
: "${BM_HOST_TEST_DB:?Run test-host.sh with its isolated DB container}"
[[ "$BM_HOST_TEST_DB" =~ ^[0-9a-f]{64}$ ]] || exit 1
[[ "$(docker inspect --format '{{.Name}}' "$BM_HOST_TEST_DB")" == '/bm-host-db' ]] || exit 1
psql() { docker exec "$BM_HOST_TEST_DB" psql -U postgres -v ON_ERROR_STOP=1 -Atc "$1"; }
self='c0000000-0000-4000-8000-000000000001'
others=('c0000000-0000-4000-8000-000000000002' 'c0000000-0000-4000-8000-000000000003' 'c0000000-0000-4000-8000-000000000004')
work=$(mktemp -d)
cleanup() {
  psql "DELETE FROM bm_cupping_v1.rooms WHERE id LIKE 'f0c0%'; DELETE FROM auth.users WHERE id::text LIKE 'c0000000-0000-4000-8000-00000000000%';" >/dev/null
  rm -rf "$work"
}
trap cleanup EXIT
psql "INSERT INTO auth.users(id,email) VALUES ('$self','concurrent-self@qa.invalid'),('${others[0]}','concurrent-2@qa.invalid'),('${others[1]}','concurrent-3@qa.invalid'),('${others[2]}','concurrent-4@qa.invalid');" >/dev/null
make_room() {
  local n="$1" proof="$2"
  psql "SELECT public.bm_cupping_v1_create(lpad('$n',32,'f0c0'),'{}'::jsonb,'$proof',repeat('ab',32));"
}
# Separate psql invocations are distinct real DB connections. The same lock
# serializes first grant creation with per-host capacity.
pids=()
for i in 1 2 3; do make_room "$i" "host-google:$self:concurrent-self" >"$work/self-$i" & pids+=("$!"); done
for pid in "${pids[@]}"; do wait "$pid"; done
[[ "$(grep -hxc t "$work"/self-* | awk '{n+=$1} END{print n}')" == '2' ]]
[[ "$(psql "SELECT count(*) FROM bm_cupping_v1.hosts WHERE user_id='$self' AND grant_origin='google-self';")" == '1' ]]
[[ "$(psql "SELECT count(*) FROM bm_cupping_v1.rooms WHERE host_user_id='$self';")" == '2' ]]
# Three existing manual rooms use five out of six active slots. Three new
# independent verified proofs race for the final slot; only one grant may persist.
manual=$(psql "SELECT id FROM auth.users WHERE email='host@example.test';")
for i in 4 5 6; do [[ "$(make_room "$i" "host:$manual")" == 't' ]]; done
pids=()
for i in 0 1 2; do make_room "$((i+7))" "host-google:${others[$i]}:concurrent-$i" >"$work/global-$i" & pids+=("$!"); done
for pid in "${pids[@]}"; do wait "$pid"; done
[[ "$(grep -hxc t "$work"/global-* | awk '{n+=$1} END{print n}')" == '1' ]]
[[ "$(psql "SELECT count(*) FROM bm_cupping_v1.rooms WHERE id LIKE 'f0c0%';")" == '6' ]]
[[ "$(psql "SELECT count(*) FROM bm_cupping_v1.hosts WHERE user_id IN ('${others[0]}','${others[1]}','${others[2]}');")" == '1' ]]
echo 'self-service concurrent per-host and global capacity: PASS (real independent connections)'
