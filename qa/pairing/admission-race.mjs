// Admission race proof: two independent OS processes create DIFFERENT sessions
// with the SAME single-use admission at the same time. Exactly one may consume
// it and create; the other must get SQLSTATE 42501 'admission already used'.
// The admission consume and the session insert are one transaction under lock.
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const [url, token, rpcToken, admission] = process.argv.slice(2)
if (!url || !token || !rpcToken || !admission) throw new Error('usage: admission-race.mjs <postgrest-url> <anon-token> <rpc-token> <admission>')

const worker = fileURLToPath(new URL('./admission-worker.mjs', import.meta.url))
const run = index => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [worker, url, token, rpcToken, String(index), admission], { stdio: ['ignore', 'pipe', 'inherit'] })
  let output = ''
  child.stdout.on('data', chunk => { output += chunk })
  child.on('error', reject)
  child.on('exit', code => code === 0 ? resolve(JSON.parse(output.trim())) : reject(new Error('admission worker ' + index + ' exited ' + code)))
})

const results = await Promise.all([run(1), run(2)])
const winners = results.filter(result => result.created === true)
const rejected = results.filter(result => result.error === '42501')
if (winners.length !== 1 || rejected.length !== 1) {
  throw new Error('expected exactly one admission winner and one 42501 rejection, got ' + JSON.stringify(results))
}
console.log('PASS: single-use admission kept exactly one winner', JSON.stringify(results))
