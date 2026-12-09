#!/usr/bin/env bash
# #146 disposable SQL-only probe. Does not launch app or deploy anything.
set -euo pipefail
root="$(git rev-parse --show-toplevel)"
current=3569702de02a53c09a97cbf8011045ab0d55fbe4
protected=d88440851ec340a58a23112503036e41418b033f
db=brewmate_release_146_scoped
image=postgres:17.6-alpine
name="brewmate-qa146-scoped-$(cat /proc/sys/kernel/random/uuid)"
owned=0
cleanup() { if [[ "$owned" == 1 ]]; then docker rm -f "$name" >/dev/null; fi; }
trap cleanup EXIT
# Require explicit locally available official image; no implicit image pull.
docker image inspect "$image" >/dev/null
git -C "$root" cat-file -e "$current^{commit}"
git -C "$root" cat-file -e "$protected^{commit}"
echo "testCommit=$(git -C "$root" rev-parse HEAD) current=$current protected=$protected"
docker run --pull=never -d --name "$name" --label qa.brewmate.release146=scoped --network none \
 -e POSTGRES_USER=postgres -e POSTGRES_PASSWORD=ci-only-scoped-146 -e POSTGRES_DB="$db" "$image" >/dev/null
owned=1
psql_qa() {
 [[ "$(docker inspect --format '{{index .Config.Labels "qa.brewmate.release146"}}' "$name")" == scoped ]] || return 1
 docker exec -i "$name" psql -X -v ON_ERROR_STOP=1 -U postgres -d "$db" "$@"
}
for ((i=0;i<60;i++)); do
 if psql_qa -Atqc 'SELECT 1' 2>/dev/null | grep -qx 1; then break; fi
 sleep 1
done
[[ "$(psql_qa -Atqc 'SELECT current_database()')" == "$db" ]]
psql_qa -Atqc 'SELECT version()'
load() { git -C "$root" show "$1:$2" | psql_qa; }
load "$current" supabase/tests/integration/postgrest_bootstrap.sql
for file in 20261123213157_sync_rls_by_code.sql 20261130165000_enforce_sync_cas_write.sql \
 20261130192000_restrict_sync_client_privileges.sql 20261201120000_harden_sync_cas_write.sql \
 20261201130000_revoke_service_role_sync_destructive.sql 20261203063600_optimize_sync_rls_initplan.sql; do
 load "$current" "supabase/migrations/$file"
done
prefix=supabase/tests/integration
load "$protected" "$prefix/protected_dataset_fixture.sql"
{
 for file in protected_shared_transition.sql protected_extraction_transition.sql protected_retirement_transition.sql protected_guarded_write.sql protected_http_write_fixture.sql; do
  git -C "$root" show "$protected:$prefix/$file" || exit 1
  printf '\n'
 done
} | psql_qa
{
 printf "SET qa.release146_scoped='yes';\n"
 cat "$root/experiments/release-safety-146/scoped-check.sql"
} | psql_qa
echo "PASS scoped SQL probe only; NOT HTTP, concurrent race, browser, Auth or release acceptance"
