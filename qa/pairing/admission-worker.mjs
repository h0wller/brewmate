// One OS process in the admission race. Both processes create DIFFERENT sessions
// with the SAME single-use admission under the database advisory lock.
// Exactly one may consume it; the other must get SQLSTATE 42501 'already used'.
import { rpc } from './postgrest.mjs'

const [url, token, rpcToken, index, admission] = process.argv.slice(2)
if (!url || !token || !rpcToken || index === undefined || !admission) throw new Error('usage: admission-worker.mjs <url> <token> <rpc-token> <index> <admission>')
const id = String(index).repeat(32).slice(0, 32)
try {
  const created = await rpc(url, token, 'bm_pairing_v1_create', {
    p_token: rpcToken,
    p_admission: admission,
    p_id: id,
    p_state: {
      kind: 'brewmate-pairing-v1', snapshot: {}, expiresAt: Date.now() + 60_000,
      updatedAt: new Date().toISOString(), createdAt: Date.now(),
    },
  })
  console.log(JSON.stringify({ index: Number(index), created }))
} catch (error) {
  const message = error instanceof Error ? error.message : String(error)
  console.log(JSON.stringify({ index: Number(index), error: /42501|already used/.test(message) ? '42501' : message }))
}
