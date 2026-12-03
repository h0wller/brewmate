// PostgreSQL integration test: two concurrent CAS writes with same original token.
// Exactly one succeeds; the loser writes nothing (0 rows or SYNC_CAS_CONFLICT).
// Uses two parallel psql sessions against the disposable docker DB.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'

const container = process.env.DB_CONTAINER
const db = process.env.DB_NAME ?? 'brewmate'
const user = process.env.DB_USER ?? 'postgres'
if (!container) { console.error('DB_CONTAINER required'); process.exit(1) }

function psql(sql) {
  return new Promise((resolve) => {
    const p = spawn('docker', ['exec', '-i', container, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', user, '-d', db], { stdio: ['pipe', 'pipe', 'pipe'] })
    let out = '', err = ''
    p.stdout.on('data', d => out += d)
    p.stderr.on('data', d => err += d)
    p.on('close', code => resolve({ code, out, err }))
    p.stdin.end(sql)
  })
}

async function main() {
  const setup = await psql(`
    DROP TABLE IF EXISTS sync_cas_conc_probe;
    CREATE TABLE sync_cas_conc_probe (id text PRIMARY KEY, data jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
    ALTER TABLE sync_cas_conc_probe ADD CONSTRAINT sync_cas_conc_probe_finite CHECK (updated_at > '-infinity'::timestamptz AND updated_at < 'infinity'::timestamptz);
    CREATE TRIGGER sync_cas_conc_probe_guard BEFORE INSERT OR UPDATE ON sync_cas_conc_probe FOR EACH ROW EXECUTE FUNCTION public.enforce_sync_cas_write();
    INSERT INTO sync_cas_conc_probe(id, data) VALUES ('RACE', '{"value":0}');
    SELECT updated_at::text FROM sync_cas_conc_probe WHERE id='RACE';
  `)
  assert.equal(setup.code, 0, setup.err || setup.out)
  const tokenMatch = setup.out.match(/\d{4}-\d{2}-\d{2}[ T][^\s|]+/)
  assert.ok(tokenMatch, 'no token: ' + setup.out)
  const token = tokenMatch[0].trim()

  const sessionSql = (value) => `
    BEGIN;
    SELECT set_config('request.method', 'PATCH', true);
    SELECT set_config('request.path', '/rest/v1/sync_cas_conc_probe', true);
    SELECT set_config('request.headers', '{"x-sync-code":"RACE","x-sync-expected-updated-at":"${token}"}', true);
    SELECT pg_advisory_lock(424242);
    SELECT pg_advisory_unlock(424242);
    UPDATE sync_cas_conc_probe SET data='{"value":${value}}', updated_at=clock_timestamp()
      WHERE id='RACE' AND updated_at='${token}'::timestamptz;
    COMMIT;
  `
  const lockHolder = spawn('docker', ['exec', '-i', container, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', user, '-d', db], { stdio: ['pipe', 'pipe', 'pipe'] })
  lockHolder.stdin.write("SELECT pg_advisory_lock(424242);\n")
  await new Promise(r => setTimeout(r, 500))

  const p1 = psql(sessionSql(101))
  const p2 = psql(sessionSql(202))
  await new Promise(r => setTimeout(r, 500))
  lockHolder.stdin.write("SELECT pg_advisory_unlock(424242);\n\\q\n")
  await new Promise(r => lockHolder.on('close', r))
  const [r1, r2] = await Promise.all([p1, p2])

  const results = [r1, r2]
  // The client sends both the updated_at predicate and the CAS header. The loser
  // therefore either matches zero rows (UPDATE 0) or, if the row is still matched,
  // gets SYNC_CAS_CONFLICT from the trigger. Both mean "no write".
  const winners = results.filter(r => r.code === 0 && /\bUPDATE 1\b/.test(r.out))
  const losers = results.filter(r => /\bUPDATE 0\b/.test(r.out) || /SYNC_CAS_CONFLICT/.test(r.err + r.out))
  assert.equal(winners.length, 1, 'exactly one winner: ' + JSON.stringify(results.map(r=>({code:r.code,err:r.err.slice(-300),out:r.out.slice(-200)}))))
  assert.equal(losers.length, 1, 'loser must not write: ' + JSON.stringify(results.map(r=>({code:r.code,err:r.err.slice(-300),out:r.out.slice(-200)}))))

  const final = await psql(`SELECT data->>'value', updated_at::text, updated_at > '${token}'::timestamptz FROM sync_cas_conc_probe WHERE id='RACE';`)
  assert.equal(final.code, 0, final.err)
  assert.match(final.out, /\b(101|202)\b/, 'final value must be winner: ' + final.out)
  assert.match(final.out, /\|\s*t\b/, 'updated_at must advance: ' + final.out)

  await psql('DROP TABLE IF EXISTS sync_cas_conc_probe;')
  console.log('PASS: concurrent CAS - exactly one winner, conflict on loser, monotonic timestamp')
}
main().catch(e => { console.error(e); process.exit(1) })
