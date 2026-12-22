// One OS process in the cross-process CAS race. Reads the row version, waits at a
// barrier, then tries to replace exactly that version. Only one process may win.
import { access, writeFile } from 'node:fs/promises'

const [url, token, id, index, barrier] = process.argv.slice(2)
if (!url || !token || !id || index === undefined || !barrier) throw new Error('usage: cas-worker.mjs <url> <token> <id> <index> <barrier>')

async function call(name, args) {
  const response = await fetch(url + '/rest/v1/rpc/' + name, {
    method: 'POST',
    headers: { apikey: token, authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify(args),
  })
  if (!response.ok) throw new Error(name + ': ' + response.status + ' ' + await response.text())
  return response.json()
}

const rows = await call('pairing_read', { p_id: id })
if (!Array.isArray(rows) || !rows[0]) throw new Error('no pairing row to race on')
const version = rows[0].version
await writeFile(barrier + '/ready-' + index, String(version))
while (true) {
  try { await access(barrier + '/go'); break } catch { await new Promise(resolve => setTimeout(resolve, 20)) }
}
const won = await call('pairing_replace', {
  p_id: id,
  p_version: version,
  p_state: {
    kind: 'brewmate-pairing-v1',
    snapshot: {},
    expiresAt: Date.now() + 60_000,
    updatedAt: new Date().toISOString(),
    createdAt: Date.now(),
    winner: Number(index),
  },
})
console.log(JSON.stringify({ index: Number(index), version, won }))
