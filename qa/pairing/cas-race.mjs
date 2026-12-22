// Cross-process CAS proof: two independent OS processes read version 0 and both
// try to replace it. Exactly one may win; the database row must end at version 1.
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const [url, token] = process.argv.slice(2)
if (!url || !token) throw new Error('usage: cas-race.mjs <postgrest-url> <service-token>')

async function call(name, args) {
  const response = await fetch(url + '/rest/v1/rpc/' + name, {
    method: 'POST',
    headers: { apikey: token, authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify(args),
  })
  if (!response.ok) throw new Error(name + ': ' + response.status + ' ' + await response.text())
  return response.json()
}

const id = randomBytes(16).toString('hex')
const barrier = await mkdtemp(join(tmpdir(), 'brewmate-cas-'))
try {
  const created = await call('pairing_create', {
    p_id: id,
    p_state: {
      kind: 'brewmate-pairing-v1', snapshot: {}, expiresAt: Date.now() + 60_000,
      updatedAt: new Date().toISOString(), createdAt: Date.now(),
    },
  })
  if (created !== true) throw new Error('pairing_create did not create the row')

  const worker = fileURLToPath(new URL('./cas-worker.mjs', import.meta.url))
  const run = index => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [worker, url, token, id, String(index), barrier], { stdio: ['ignore', 'pipe', 'inherit'] })
    let output = ''
    child.stdout.on('data', chunk => { output += chunk })
    child.on('error', reject)
    child.on('exit', code => code === 0 ? resolve(JSON.parse(output.trim())) : reject(new Error('worker ' + index + ' exited ' + code)))
  })

  const workers = [run(0), run(1)]
  for (const index of [0, 1]) {
    while (true) {
      try { await access(barrier + '/ready-' + index); break } catch { await new Promise(resolve => setTimeout(resolve, 20)) }
    }
  }
  await writeFile(barrier + '/go', '')
  const results = await Promise.all(workers)
  const winners = results.filter(result => result.won === true)
  if (winners.length !== 1) throw new Error('expected exactly one CAS winner, got ' + JSON.stringify(results))
  const rows = await call('pairing_read', { p_id: id })
  if (rows[0]?.version !== 1) throw new Error('expected row version 1, got ' + JSON.stringify(rows))
  console.log('PASS: cross-process CAS kept exactly one winner', JSON.stringify(results))
} finally {
  await rm(barrier, { recursive: true, force: true })
}
