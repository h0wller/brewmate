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

# Close the DELETE + INSERT rewrite path for service_role before auditing ACLs.
docker exec -i "$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres -d brewmate \
  < supabase/migrations/20261201130000_revoke_service_role_sync_destructive.sql

# Cache request-header lookup in scalar subqueries before testing RLS behavior.
docker exec -i "$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres -d brewmate \
  < supabase/migrations/20261203063600_optimize_sync_rls_initplan.sql

# The sync RLS request-header expressions must use per-statement InitPlans.
docker exec -i "$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres -d brewmate \
  < supabase/tests/integration/sync_rls_initplan.test.sql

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

# C1 (#146/#158): provision the disposable protected dataset with trusted owner
# SQL, then audit its catalog/ACL/generation fence. No client write path exists.
docker exec -i "$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres -d brewmate \
  < supabase/tests/integration/protected_dataset_fixture.sql

docker exec -i "$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres -d brewmate \
  < supabase/tests/integration/protected_dataset_acl.test.sql

# C2a (#165): pure protected shared-ID transition checks in a single
# transaction. Roll back the private validator schema before starting HTTP.
cat supabase/tests/integration/protected_shared_transition.sql \
    supabase/tests/integration/protected_shared_transition.test.sql \
  | docker exec -i "$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres -d brewmate

# C2b1 (#169): compose the shared validator and immutable observation
# validator in a fresh disposable transaction; rollback before HTTP.
cat supabase/tests/integration/protected_shared_transition.sql \
    supabase/tests/integration/protected_extraction_transition.sql \
    supabase/tests/integration/protected_extraction_transition.test.sql \
  | docker exec -i "$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres -d brewmate

# C2b2 (#171): measured-cup retirement / terminal observation ledger.
cat supabase/tests/integration/protected_shared_transition.sql \
    supabase/tests/integration/protected_extraction_transition.sql \
    supabase/tests/integration/protected_retirement_transition.sql \
    supabase/tests/integration/protected_retirement_transition.test.sql \
  | docker exec -i "$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres -d brewmate

# C2c1 (#179): owner-only guarded CAS writes to a synthetic row, rollback
# all changes before existing real HTTP tests (no new client grant).
cat supabase/tests/integration/protected_shared_transition.sql \
    supabase/tests/integration/protected_extraction_transition.sql \
    supabase/tests/integration/protected_retirement_transition.sql \
    supabase/tests/integration/protected_guarded_write.sql \
    supabase/tests/integration/protected_guarded_write.test.sql \
  | docker exec -i "$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres -d brewmate

# C2c1 follow-up: actual two-session protected CAS contention, commit
# and rollback. Private functions and synthetic row removed before HTTP.
DB_CONTAINER="$DB_CONTAINER" DB_NAME=brewmate DB_USER=postgres \
  node supabase/tests/integration/protected_guarded_write_concurrency.mjs

# Concurrency: two parallel psql sessions with same CAS token - exactly one wins.
DB_CONTAINER="$DB_CONTAINER" DB_NAME=brewmate DB_USER=postgres \
  node supabase/tests/integration/sync_cas_concurrency.mjs

# C2c2 (#181): install disposable authenticated HTTP fixture before schema cache.
cat supabase/tests/integration/protected_shared_transition.sql \
    supabase/tests/integration/protected_extraction_transition.sql \
    supabase/tests/integration/protected_retirement_transition.sql \
    supabase/tests/integration/protected_guarded_write.sql \
    supabase/tests/integration/protected_http_write_fixture.sql \
  | docker exec -i "$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres -d brewmate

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

# C1 (#146/#158): real anon/authenticated/service_role HTTP checks. The store is
# read-only for anon by row code; every client write must fail closed.
POSTGREST_URL='http://127.0.0.1:3000' PGRST_JWT_SECRET="$JWT_SECRET" \
  node supabase/tests/integration/protected_dataset_postgrest.mjs

# C2c2: synthetic authenticated JWTs on the real disposable HTTP endpoint.
DB_CONTAINER="$DB_CONTAINER" POSTGREST_URL='http://127.0.0.1:3000' PGRST_JWT_SECRET="$JWT_SECRET" \
  node supabase/tests/integration/protected_http_write_postgrest.mjs

# I2 (#188): real browser + IndexedDB + real disposable PostgREST.
# Opt-in in the PR-only CI step, before the existing fixture cleanup.
if [[ "${BREWMATE_I2_BROWSER:-0}" == 1 ]]; then
  DB_CONTAINER="$DB_CONTAINER" POSTGREST_URL='http://127.0.0.1:3000' PGRST_JWT_SECRET="$JWT_SECRET" \
    node supabase/tests/integration/protected_browser_outbox.mjs
fi

# #221 C3a: late privilege fence after the existing HTTP and I2 evidence.
docker exec -i "$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres -d brewmate \
  < supabase/tests/integration/protected_gateway_fence.sql
DB_CONTAINER="$DB_CONTAINER" POSTGREST_URL='http://127.0.0.1:3000' PGRST_JWT_SECRET="$JWT_SECRET" \
  node supabase/tests/integration/protected_gateway_fence_postgrest.mjs
DB_CONTAINER="$DB_CONTAINER" POSTGREST_URL='http://127.0.0.1:3000' PGRST_JWT_SECRET="$JWT_SECRET" \
  node supabase/tests/integration/protected_gateway_http_postgrest.mjs
docker exec -i "$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres -d brewmate \
  < supabase/tests/integration/protected_gateway_fence_cleanup.sql

# Remove only the C2c2 disposable fixture before the existing global ACL
# audit. Its production-shaped prohibition on exposed client RPC is unchanged.
docker exec -i "$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres -d brewmate \
  < supabase/tests/integration/protected_http_write_cleanup.sql
docker exec -i "$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres -d brewmate \
  < supabase/tests/integration/protected_dataset_acl.test.sql

# Real PostgREST DELETE as service_role: the revoked privilege must fail with
# SQLSTATE 42501 (not RLS filtering) and leave the row intact.
docker exec -i "$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres -d brewmate \
  -c "INSERT INTO public.sync(id, data) VALUES ('QA-SERVICE-ROLE-DELETE', '{\"value\":1}') ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data"

POSTGREST_URL='http://127.0.0.1:3000' PGRST_JWT_SECRET="$JWT_SECRET" \
  node --input-type=module <<'NODE'
import { createHmac } from 'node:crypto'
import assert from 'node:assert/strict'

const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
const sign = (role) => {
  const head = encode({ alg: 'HS256', typ: 'JWT' })
  const payload = encode({ role, aud: role, exp: Math.floor(Date.now() / 1000) + 3600 })
  const input = head + '.' + payload
  const signature = createHmac('sha256', process.env.PGRST_JWT_SECRET).update(input).digest('base64url')
  return input + '.' + signature
}

const token = sign('service_role')
const res = await fetch(`${process.env.POSTGREST_URL}/sync?id=eq.QA-SERVICE-ROLE-DELETE`, {
  method: 'DELETE',
  headers: { apikey: token, Authorization: `Bearer ${token}`, Prefer: 'return=representation' },
})
const body = await res.json().catch(() => ({}))
assert.ok([401, 403].includes(res.status), `service_role DELETE must be denied, got ${res.status}: ${JSON.stringify(body)}`)
assert.equal(body.code, '42501', 'service_role DELETE must fail on SQL privilege, not RLS')
assert.match(String(body.message ?? ''), /permission denied/i)
console.log('PASS: PostgREST DELETE as service_role denied with 42501')
NODE

docker exec -i "$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres -d brewmate <<'SQL'
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sync WHERE id = 'QA-SERVICE-ROLE-DELETE') THEN
    RAISE EXCEPTION 'TEST_FAILED: denied service_role DELETE removed the row';
  END IF;
END;
$$;
SQL

# The service_role revoke migration is reversible: re-granting DELETE/TRUNCATE
# inside a transaction and rolling back restores the least-privilege contract.
docker exec -i "$DB_CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres -d brewmate <<'SQL'
BEGIN;
GRANT DELETE, TRUNCATE ON TABLE public.sync TO service_role;
DO $$
BEGIN
  IF NOT has_table_privilege('service_role', 'public.sync', 'DELETE')
     OR NOT has_table_privilege('service_role', 'public.sync', 'TRUNCATE') THEN
    RAISE EXCEPTION 'TEST_FAILED: service_role rollback grant did not apply';
  END IF;
END;
$$;
ROLLBACK;
DO $$
BEGIN
  IF has_table_privilege('service_role', 'public.sync', 'DELETE')
     OR has_table_privilege('service_role', 'public.sync', 'TRUNCATE') THEN
    RAISE EXCEPTION 'TEST_FAILED: service_role destructive privileges returned after rollback';
  END IF;
END;
$$;
SQL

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
