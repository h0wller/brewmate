// Shared database quota proof: with max_sessions = 1, two independent OS
// processes create at the same time. Exactly one succeeds and the other gets
// SQLSTATE 54000, so the limit is enforced in the database, not per instance.
// Each worker uses its own admission; the quota refusal must not burn it.
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { rpc } from './postgrest.mjs'

const [url, token, rpcToken, adm1, adm2, adm3] = process.argv.slice(2)
if (!url || !token || !rpcToken || !adm1 || !adm2 || !adm3) throw new Error('usage: quota-race.mjs <postgrest-url> <anon-token> <rpc-token> <adm1> <adm2> <adm3>')

const worker = fileURLToPath(new URL('./quota-worker.mjs', import.meta.url))
const run = (index, admission) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [worker, url, token, rpcToken, String(index), admission], { stdio: ['ignore', 'pipe', 'inherit'] })
  let output = ''
  child.stdout.on('data', chunk => { output += chunk })
  child.on('error', reject)
  child.on('exit', code => code === 0 ? resolve(JSON.parse(output.trim())) : reject(new Error('quota worker ' + index + ' exited ' + code)))
})

const results = await Promise.all([run(1, adm1), run(2, adm2)])
const winners = results.filter(result => result.created === true)
const rejected = results.filter(result => result.error === '54000')
if (winners.length !== 1 || rejected.length !== 1) {
  throw new Error('expected exactly one winner and one quota rejection, got ' + JSON.stringify(results))
}
// Квота сохраняется: ещё одна попытка тоже отклоняется (с свежим допуском).
let stillLimited = false
try {
  await rpc(url, token, 'bm_pairing_v1_create', {
    p_token: rpcToken,
    p_admission: adm3,
    p_id: '3'.repeat(32),
    p_state: {
      kind: 'brewmate-pairing-v1', snapshot: {}, expiresAt: Date.now() + 60_000,
      updatedAt: new Date().toISOString(), createdAt: Date.now(),
    },
  })
} catch (error) {
  stillLimited = /54000/.test(error instanceof Error ? error.message : String(error))
}
if (!stillLimited) throw new Error('the shared session quota did not persist after the race')
console.log('PASS: shared DB quota kept exactly one winner', JSON.stringify(results))
