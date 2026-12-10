// C2c1: actual concurrent protected CAS sessions on the disposable CI DB.
// Never connect to Supabase or a production database. The private test
// functions and synthetic row exist only between setup and cleanup, before HTTP.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'

const container = process.env.DB_CONTAINER
const db = process.env.DB_NAME ?? 'brewmate'
const user = process.env.DB_USER ?? 'postgres'
assert.ok(container?.startsWith('brewmate-sync-cas-db-'), 'disposable CI container required')
assert.equal(db, 'brewmate', 'disposable CI database required')
assert.equal(user, 'postgres', 'test owner required')

const code = 'QA-C2C1-RACE'
const holderName = 'brewmate-c2c1-holder'
const waiterName = 'brewmate-c2c1-waiter'
const empty = { recipes: [], sessions: [], beans: [], logs: [], grindChecks: [], dialInProfiles: [], deleted: {} }
const withRecipe = label => ({ ...empty, recipes: [{ id: 'race-recipe', updatedAt: 10, label }] })
const literal = value => "'" + String(value).replaceAll("'", "''") + "'"

function session() {
  const child = spawn('docker', ['exec', '-i', container, 'psql', '-X', '-qAt',
    '-v', 'ON_ERROR_STOP=1', '-U', user, '-d', db], { stdio: ['pipe', 'pipe', 'pipe'] })
  let out = '', err = ''
  child.stdout.on('data', chunk => { out += chunk })
  child.stderr.on('data', chunk => { err += chunk })
  child.stdin.on('error', () => { /* exit status provides failure evidence */ })
  const timer = setTimeout(() => child.kill('SIGKILL'), 45_000)
  const done = new Promise((resolve, reject) => {
    child.once('error', error => { clearTimeout(timer); reject(error) })
    child.once('close', status => { clearTimeout(timer); resolve({ status, out, err }) })
  })
  return { child, done }
}

async function psql(sql) {
  const s = session()
  s.child.stdin.end(sql + '\n')
  const result = await s.done
  assert.equal(result.status, 0, result.err || result.out)
  return result.out.trim()
}

async function waitFor(sql, label) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (await psql(sql) === 't') return
    await delay(100)
  }
  assert.fail(label)
}

const rowSql = "SELECT to_jsonb(d)::text FROM public.protected_dataset AS d WHERE code=" + literal(code)
const unrelatedSql = "SELECT coalesce(jsonb_agg(to_jsonb(d) ORDER BY d.code),'[]'::jsonb)::text FROM public.protected_dataset AS d WHERE code<>" + literal(code)
const readRow = async () => JSON.parse(await psql(rowSql + ';'))

function call(token, payload) {
  assert.equal(typeof token.updated_at, 'string')
  assert.ok(Number.isInteger(token.generation))
  return 'SELECT protected_contract_test.guarded_protected_write(' +
    [literal(code), 1, token.generation, literal(token.updated_at) + '::timestamptz',
      literal(JSON.stringify(payload)) + '::jsonb'].join(',') + ');'
}

function begin(name) {
  return 'SET application_name=' + literal(name) +
    "; BEGIN ISOLATION LEVEL READ COMMITTED; SET LOCAL statement_timeout='25s';" +
    " SET LOCAL idle_in_transaction_session_timeout='30s';"
}

async function race(token, firstData, secondData, end, expectedSecond) {
  const holder = session()
  let waiter
  try {
    holder.child.stdin.write(begin(holderName) + '\n' + call(token, firstData) + '\n')
    // Do not guess scheduling using sleep. A must have finished its write
    // and be holding the uncommitted row while idle in transaction.
    await waitFor(
      "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE application_name=" +
      literal(holderName) + " AND state='idle in transaction');",
      'holder never reached idle in transaction',
    )
    waiter = session()
    waiter.child.stdin.end(begin(waiterName) + '\n' + call(token, secondData) + '\nCOMMIT;\n')
    // Prove actual lock contention before releasing A. Otherwise a sequential
    // stale-token test could falsely pass as a concurrency test.
    await waitFor(
      "SELECT EXISTS(SELECT 1 FROM pg_stat_activity b JOIN pg_stat_activity a ON a.pid=ANY(pg_blocking_pids(b.pid)) WHERE b.application_name=" +
      literal(waiterName) + " AND a.application_name=" + literal(holderName) + ");",
      'second transaction was not blocked by first transaction',
    )
    holder.child.stdin.end(end + ';\n')
    const [a, b] = await Promise.all([holder.done, waiter.done])
    assert.equal(a.status, 0, a.err || a.out)
    assert.equal(b.status, 0, b.err || b.out)
    assert.equal(a.out.trim(), 'ok', 'first statement result')
    assert.equal(b.out.trim(), expectedSecond, 'second statement result')
    const actual = await readRow()
    assert.deepEqual(actual.data, end === 'COMMIT' ? firstData : secondData)
    assert.equal(actual.generation, token.generation + 1, 'exactly one committed generation')
    // Use PostgreSQL timestamp comparison: do not round microseconds in JS.
    assert.equal(await psql('SELECT updated_at>' + literal(token.updated_at) +
      '::timestamptz FROM public.protected_dataset WHERE code=' + literal(code) + ';'), 't')
    return actual
  } finally {
    if (!holder.child.stdin.destroyed && !holder.child.stdin.writableEnded) {
      holder.child.stdin.end('ROLLBACK;\n')
    }
    await Promise.allSettled([holder.done, ...(waiter ? [waiter.done] : [])])
  }
}

async function main() {
  const unrelated = await psql(unrelatedSql + ';')
  const sources = await Promise.all([
    'protected_shared_transition.sql',
    'protected_extraction_transition.sql',
    'protected_retirement_transition.sql',
    'protected_guarded_write.sql',
  ].map(file => readFile(new URL(file, import.meta.url), 'utf8')))
  let installed = false
  try {
    // The first source begins the transaction. Existing validators and exact
    // tested function are loaded, not copied or reimplemented in this harness.
    await psql(sources.join('\n') + '\nINSERT INTO public.protected_dataset(code,generation,data) VALUES (' +
      literal(code) + ',1,' + literal(JSON.stringify(empty)) + '::jsonb); COMMIT;')
    installed = true
    const initial = await readRow()
    const first = await race(initial, withRecipe('holder-commit'), withRecipe('waiter-conflict'), 'COMMIT', 'conflict')
    console.log('PASS: C2c1 concurrent commit, observed row lock, one winner and stale conflict')
    await race(first, withRecipe('holder-rollback'), withRecipe('waiter-commit'), 'ROLLBACK', 'ok')
    console.log('PASS: C2c1 concurrent rollback, observed row lock, waiter succeeds with original token')
  } finally {
    if (installed) {
      await psql('BEGIN; DROP SCHEMA protected_contract_test CASCADE; DELETE FROM public.protected_dataset WHERE code=' +
        literal(code) + '; COMMIT;')
      assert.equal(await psql("SELECT to_regnamespace('protected_contract_test') IS NULL;"), 't')
      assert.equal(await psql('SELECT NOT EXISTS(SELECT 1 FROM public.protected_dataset WHERE code=' + literal(code) + ');'), 't')
      assert.equal(await psql(unrelatedSql + ';'), unrelated, 'unrelated rows unchanged')
    }
  }
  console.log('PASS: C2c1 concurrent harness cleaned before HTTP; unrelated rows unchanged')
}

main().catch(error => { console.error(error); process.exitCode = 1 })
