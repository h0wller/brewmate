import seed from '../../bean-glossary.json'
import { boundedJSON } from '../boundedJSON'
import { LIMIT, parseGlossary, type GlossarySnapshot } from './glossaryFormat'

export { parseGlossary } from './glossaryFormat'

const KEY = 'brewmate.bean-glossary.v1'
export const bundledGlossary = parseGlossary(seed)

function readSnapshot(raw: string | null) {
  try {
    if (raw && raw.length <= LIMIT && new TextEncoder().encode(raw).length <= LIMIT) {
      const cached = parseGlossary(JSON.parse(raw))
      if (cached.revision > bundledGlossary.revision) return cached
    }
  } catch { /* Ignore a damaged cache. */ }
  return bundledGlossary
}

export function cachedGlossary() {
  try { return readSnapshot(localStorage.getItem(KEY)) }
  catch { return bundledGlossary }
}

export async function refreshGlossary() {
  try {
    const response = await fetch('/bean-glossary.json', {
      mode: 'same-origin', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
      cache: 'no-cache', signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) return cachedGlossary()
    const data = await boundedJSON(response, LIMIT)
    const next = parseGlossary(data)
    const commit = () => {
      // A newer response may have arrived in another tab during the download.
      const current = readSnapshot(localStorage.getItem(KEY))
      if (next.revision <= current.revision) return current
      for (const id of current.entries.keys()) if (!next.entries.has(id)) return current
      localStorage.setItem(KEY, JSON.stringify(data))
      return next
    }
    return navigator.locks ? await navigator.locks.request(KEY, commit) : commit()
  } catch { return cachedGlossary() }
}

let pending: Promise<GlossarySnapshot> | undefined
let checkedAt = 0

export function checkGlossary() {
  if (pending) return pending
  if (!navigator.onLine || Date.now() - checkedAt < 86_400_000) return
  checkedAt = Date.now()
  pending = refreshGlossary().finally(() => { pending = undefined })
  return pending
}
