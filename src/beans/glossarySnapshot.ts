import seed from '../../bean-glossary.json'
import { boundedJSON } from '../boundedJSON'
import { isBeanProcess } from './processLabel'

const KEY = 'brewmate.bean-glossary.v1'
const LIMIT = 128 * 1024
const required = ['origin', 'process:washed', 'process:natural', 'process:honey', 'variety:bourbon', 'variety:caturra']
const source = /^https:\/\/(?:pmc\.ncbi\.nlm\.nih\.gov\/articles\/PMC\d+\/|pubmed\.ncbi\.nlm\.nih\.gov\/\d+\/|varieties\.worldcoffeeresearch\.org\/varieties\/[a-z0-9-]+)$/
type Entry = typeof seed.entries[number]
export type GlossarySnapshot = { revision: number; entries: Map<string, Entry> }

function exact(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
}

function localized(value: unknown, limit: number): value is Entry['text'] {
  return exact(value, ['ru', 'en']) && Object.values(value).every(s =>
    typeof s === 'string' && s.trim() && s.length <= limit && !/\p{Cc}/u.test(s))
}

function validId(id: string) {
  return id === 'origin' || (id.startsWith('process:') && isBeanProcess(id.slice(8))) ||
    (id === id.normalize('NFKC').toLowerCase() && /^variety:[\p{L}\d]+(?:[ -][\p{L}\d]+)*$/u.test(id))
}

export function parseGlossary(data: unknown): GlossarySnapshot {
  if (!exact(data, ['formatVersion', 'revision', 'entries']) || data.formatVersion !== 1 ||
      typeof data.revision !== 'number' || !Number.isSafeInteger(data.revision) || data.revision < 1 ||
      !Array.isArray(data.entries) || data.entries.length > 256) throw new Error('Invalid glossary')
  const entries = new Map<string, Entry>()
  for (const row of data.entries) {
    if (!exact(row, ['id', 'title', 'text', 'source']) || typeof row.id !== 'string' || row.id.length > 100 ||
        !validId(row.id) || entries.has(row.id) || !localized(row.title, 100) || !localized(row.text, 800) ||
        typeof row.source !== 'string' || row.source.length > 256 || !source.test(row.source)) {
      throw new Error('Invalid glossary entry')
    }
    entries.set(row.id, { id: row.id, title: row.title, text: row.text, source: row.source })
  }
  if (!required.every(id => entries.has(id))) throw new Error('Incomplete glossary')
  return { revision: data.revision, entries }
}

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
