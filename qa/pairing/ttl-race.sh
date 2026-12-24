#!/usr/bin/env bash
# Real PostgreSQL regression: expiry must be checked AFTER the admission lock.
# Run only against the dedicated QA database, with a psql command as argv.
set -euo pipefail

psql=("$@" -X -v ON_ERROR_STOP=1)
tmp=$(mktemp -d)
holder=''
cleanup() {
  if [[ -n "$holder" ]]; then kill "$holder" 2>/dev/null || true; wait "$holder" 2>/dev/null || true; fi
  "${psql[@]}" -q >/dev/null <<'SQL' || true
DELETE FROM bm_pairing_v1.sessions WHERE id = repeat('9',32);
DELETE FROM bm_pairing_v1.access WHERE token_digest = encode(sha256(convert_to('qa-lock-ttl-token','UTF8')), 'hex');
SQL
  rm -rf "$tmp"
}
trap cleanup EXIT

# Keep the fixture isolated from the later admission/CAS/quota race fixtures.
"${psql[@]}" -q <<'SQL'
INSERT INTO bm_pairing_v1.access VALUES (encode(sha256(convert_to('qa-lock-ttl-token','UTF8')), 'hex'));
INSERT INTO bm_pairing_v1.sessions (id, state) VALUES (repeat('9',32),
  jsonb_build_object('kind','brewmate-pairing-v1','hostDigest',repeat('a',64),
    'snapshot','{}'::jsonb,'updatedAt','2026-01-01T00:00:00.000Z',
    'expiresAt',(extract(epoch FROM clock_timestamp())*1000)::bigint+10000,'createdAt',1));
SQL

# The lock holder does not release until it has observed a replay actually
# waiting before expiry, and the database clock then crosses that expiry.
"${psql[@]}" -q >"$tmp/holder" 2>&1 <<'SQL' &
SET application_name = 'pairing-ttl-holder';
SET statement_timeout = '20s';
BEGIN;
SELECT pg_advisory_xact_lock(734005427);
DO $$
DECLARE
  expiry bigint;
BEGIN
  SELECT (state->>'expiresAt')::bigint INTO STRICT expiry
  FROM bm_pairing_v1.sessions WHERE id = repeat('9',32);
  LOOP
    PERFORM pg_stat_clear_snapshot();
    IF EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name = 'pairing-ttl-replay'
        AND wait_event_type = 'Lock' AND wait_event = 'advisory') THEN
      EXIT;
    END IF;
    IF (extract(epoch FROM clock_timestamp())*1000)::bigint >= expiry THEN
      RAISE EXCEPTION 'TEST_FAILED: replay was not observed waiting before expiry';
    END IF;
    PERFORM pg_sleep(0.05);
  END LOOP;
  IF (extract(epoch FROM clock_timestamp())*1000)::bigint >= expiry THEN
    RAISE EXCEPTION 'TEST_FAILED: replay entered lock queue after expiry';
  END IF;
  PERFORM pg_sleep(GREATEST(0, (expiry - extract(epoch FROM clock_timestamp())*1000)/1000)+0.1);
END;
$$;
COMMIT;
SQL
holder=$!

# Observe the holder's acquired advisory lock before starting the replay.
ready=0
for _ in $(seq 1 50); do
  if [[ "$("${psql[@]}" -Atq -c "SELECT count(*) FROM pg_locks l JOIN pg_stat_activity a ON l.pid=a.pid WHERE a.application_name='pairing-ttl-holder' AND l.locktype='advisory' AND l.granted")" == 1 ]]; then
    ready=1
    break
  fi
  sleep 0.05
done
if [[ "$ready" != 1 ]]; then
  cat "$tmp/holder" >&2
  echo 'TEST_FAILED: advisory lock holder not ready' >&2
  exit 1
fi

set +e
"${psql[@]}" -q >"$tmp/replay" 2>&1 <<'SQL'
\set VERBOSITY verbose
SET application_name = 'pairing-ttl-replay';
SET statement_timeout = '20s';
SELECT public.bm_pairing_v1_create('qa-lock-ttl-token','unused',repeat('9',32),
  jsonb_build_object('kind','brewmate-pairing-v1','hostDigest',repeat('a',64),
    'snapshot','{}'::jsonb,'updatedAt','2026-01-01T00:00:00.000Z',
    'expiresAt',9999999999999,'createdAt',1));
SQL
result=$?
wait "$holder"
holder_result=$?
holder=''
set -e
if [[ "$holder_result" != 0 || "$result" == 0 ]] || ! grep -q '23505: pairing session conflict' "$tmp/replay"; then
  cat "$tmp/holder" "$tmp/replay" >&2
  echo 'TEST_FAILED: expired replay did not reject with SQLSTATE 23505 after lock wait' >&2
  exit 1
fi

# Conflict neither deleted nor mutated the expired session; normal sweep owns cleanup.
"${psql[@]}" -q <<'SQL'
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM bm_pairing_v1.sessions WHERE id = repeat('9',32)
      AND version = 0 AND state->>'hostDigest' = repeat('a',64)
      AND state->'snapshot' = '{}'::jsonb AND state->>'updatedAt' = '2026-01-01T00:00:00.000Z'
      AND (state->>'expiresAt')::bigint < (extract(epoch FROM clock_timestamp())*1000)::bigint) THEN
    RAISE EXCEPTION 'TEST_FAILED: expired replay changed the original row';
  END IF;
END;
$$;
SQL
echo 'PASS: original replay waited before expiry and was rejected after expiry (SQLSTATE 23505)'
