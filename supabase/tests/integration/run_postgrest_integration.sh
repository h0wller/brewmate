#!/usr/bin/env bash
set -euo pipefail

RUN_SUFFIX="$(printenv GITHUB_RUN_ID || true)"
if [[ -z "$RUN_SUFFIX" ]]; then
  RUN_SUFFIX="local-$$"
fi
NETWORK="brewmate-sync-cas-$RUN_SUFFIX"
DB_CONTAINER="brewmate-sync-cas-db-$RUN_SUFFIX"
API_CONTAINER="brewmate-sync-cas-api-$RUN_SUFFIX"
JWT_SECRET='ci-only-postgrest-jwt-secret-long-enough-1234567890'

cleanup() {
  local exit_code=$?
  if [[ "$exit_code" -ne 0 ]]; then
    docker logs "$API_CONTAINER" >&2 2>/dev/null || true
    docker logs "$DB_CONTAINER" >&2 2>/dev/null || true
  fi
  docker rm -f "$API_CONTAINER" "$DB_CONTAINER" >/dev/null 2>&1 || true
  docker network rm "$NETWORK" >/dev/null 2>&1 || true
  return "$exit_code"
}
trap cleanup EXIT

docker network create "$NETWORK" >/dev/null

docker run --detach --name "$DB_CONTAINER" --network "$NETWORK" \
  --env POSTGRES_USER=postgres \
  --env POSTGRES_PASSWORD=postgres \
  --env POSTGRES_DB=brewmate \
  postgres:17.6-alpine >/dev/null

# The official image briefly starts a socket-only server while initializing
# the data directory. Wait for the final TCP listener and the actual DB query,
# not the transient Unix-socket server reported by a default pg_isready call.
ready=0
for _ in $(seq 1 60); do
  if docker exec "$DB_CONTAINER" pg_isready -h 127.0.0.1 -U postgres -d brewmate >/dev/null 2>&1 \
    && docker exec "$DB_CONTAINER" psql -h 127.0.0.1 -q -tAc 'SELECT 1' -U postgres -d brewmate >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 1
done
if [[ "$ready" != 1 ]]; then
  echo 'PostgreSQL TCP listener/database did not become ready' >&2
  docker logs "$DB_CONTAINER" >&2 || true
  exit 1
fi

docker exec -i "$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres -d brewmate \
  < supabase/tests/integration/postgrest_bootstrap.sql

# Replay the checked-in database history from an empty local database.
docker exec -i "$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres -d brewmate \
  < supabase/migrations/20261123213157_sync_rls_by_code.sql

docker exec -i "$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres -d brewmate \
  < supabase/tests/integration/postgrest_schema_privileges.test.sql

docker exec -i "$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres -d brewmate \
  < supabase/migrations/20261130165000_enforce_sync_cas_write.sql

docker exec -i "$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres -d brewmate \
  < supabase/migrations/20261130192000_restrict_sync_client_privileges.sql

# Harden the write boundary: server-owned updated_at, context gate, finite CHECK.
docker exec -i "$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres -d brewmate \
  < supabase/migrations/20261201120000_harden_sync_cas_write.sql

# Verify the client roles have only non-destructive table privileges.
docker exec -i "$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres -d brewmate \
  < supabase/tests/integration/sync_client_privileges.test.sql

# Negative control: the ACL audit must reject even a non-destructive direct
# table grant to PUBLIC. The psql connection is enclosed in a transaction;
# closing after the expected assertion failure automatically rolls it back.
if negative_output="$(
  {
    printf 'BEGIN;\nGRANT SELECT ON TABLE public.sync TO PUBLIC;\n'
    cat supabase/tests/integration/sync_client_privileges.test.sql
    printf '\nROLLBACK;\n'
  } | docker exec -i "$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres -d brewmate 2>&1
)"; then
  echo 'ACL audit failed to reject a direct PUBLIC SELECT grant on public.sync' >&2
  exit 1
fi
if ! grep -q 'public.sync ACL' <<<"$negative_output"; then
  printf '%s\n' "$negative_output" >&2
  echo 'ACL negative control failed for an unexpected reason' >&2
  exit 1
fi

# A separate table permits HTTP verification of authenticated-role enforcement
# without adding an authenticated policy to the production-shaped public.sync table.
docker exec -i "$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres -d brewmate \
  < supabase/tests/integration/postgrest_auth_probe.sql

# Keep the transaction-scoped SQL regression suite in the same local DB.
docker exec -i "$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres -d brewmate \
  < supabase/tests/database/sync_cas_write.test.sql

# Prove the legacy DELETE/INSERT bypass and that #81 closes it.
docker exec -i "$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres -d brewmate \
  < supabase/tests/integration/sync_delete_insert_bypass.test.sql

# Concurrency: two parallel psql sessions with same CAS token - exactly one wins.
DB_CONTAINER="$DB_CONTAINER" DB_NAME=brewmate DB_USER=postgres \
  node supabase/tests/integration/sync_cas_concurrency.mjs

docker run --detach --name "$API_CONTAINER" --network "$NETWORK" -p 3000:3000 \
  --env "PGRST_DB_URI=postgres://authenticator:ci-only-authenticator-password@$DB_CONTAINER:5432/brewmate" \
  --env PGRST_DB_SCHEMAS=public \
  --env PGRST_DB_ANON_ROLE=anon \
  --env PGRST_JWT_SECRET="$JWT_SECRET" \
  postgrest/postgrest:v14.17 >/dev/null

POSTGREST_URL='http://127.0.0.1:3000' PGRST_JWT_SECRET="$JWT_SECRET" \
  node supabase/tests/integration/sync_cas_postgrest.mjs

POSTGREST_URL='http://127.0.0.1:3000' PGRST_JWT_SECRET="$JWT_SECRET" \
  node supabase/tests/integration/sync_cas_supabase_client.mjs

# Verify both migrations can be rolled back on this disposable database. The
# rollback test runs inside a transaction and restores the migrated state.
docker exec -i "$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres -d brewmate \
  < supabase/tests/integration/sync_cas_least_privilege_rollback.test.sql

# Ensure the rollback verification left the effective client ACL contract intact.
docker exec -i "$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres -d brewmate \
  < supabase/tests/integration/sync_client_privileges.test.sql

# Reproduce the platform-owned supabase_admin public default ACL model on the
# same disposable PostgreSQL 17 cluster. This is separate from application
# owner defaults above and is deliberately never run against Supabase.
docker exec -i "$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres -d brewmate \
  < supabase/tests/integration/platform_default_acl_probe_setup.sql

# Connect as supabase_admin itself (not SET ROLE) so object ownership and
# SECURITY DEFINER execution use the modelled platform superuser identity.
docker exec -i "$DB_CONTAINER" env PGPASSWORD='ci-only-platform-admin-password' \
  psql -v ON_ERROR_STOP=1 -h 127.0.0.1 -U supabase_admin -d brewmate \
  < supabase/tests/integration/platform_default_acl_probe_objects.sql

POSTGREST_URL='http://127.0.0.1:3000' PGRST_JWT_SECRET="$JWT_SECRET" \
  node supabase/tests/integration/platform_default_acl_probe.mjs

