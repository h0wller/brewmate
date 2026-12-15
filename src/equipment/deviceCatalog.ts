import seed from './coffeejsonSeed.json'

export const GEAR_SOURCE = 'https://coffeejson.org/registries/gear.json'
export const GEAR_CHECK_INTERVAL = 24 * 60 * 60_000
const MAX_BYTES = 256 * 1024
const KEY = 'brewmate.equipment-catalog.v1'

type ScaleCandidate = { id: string; label: string }
type Snapshot = { sourceVersion: string; scales: ScaleCandidate[]; checkedAt: number }
const bundled: Snapshot = { ...seed, checkedAt: 0 }

function candidates(rows: unknown): ScaleCandidate[] {
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 200) throw new Error('Invalid scale list')
  const seen = new Set<string>()
  return rows.map(row => {
    const { id, label } = row ?? {}
    if (typeof id !== 'string' || id.length > 80 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) || seen.has(id) ||
        typeof label !== 'string' || !label.trim() || label.length > 120 || /[\u0000-\u001f\u007f]/.test(label)) {
      throw new Error('Invalid scale entry')
    }
    seen.add(id)
    return { id, label }
  }).sort((a, b) => a.label.localeCompare(b.label, 'en'))
}

function version(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('Invalid registry version')
  return value
}

export function parseRegistry(raw: unknown, checkedAt: number): Snapshot {
  if (!raw || typeof raw !== 'object' || !('gear' in raw) ||
      !Array.isArray(raw.gear) || raw.gear.length > 2000 || !('version' in raw)) throw new Error('Invalid registry')
  return {
    sourceVersion: version(raw.version), checkedAt,
    scales: candidates(raw.gear.filter(row => Array.isArray(row?.roles) && row.roles.includes('scale'))),
  }
}

export function cachedCatalog(getStorage: () => Pick<Storage, 'getItem'>): Snapshot {
  try {
    const raw = JSON.parse(getStorage().getItem(KEY) ?? 'null')
    if (!raw || typeof raw.checkedAt !== 'number' || !Number.isSafeInteger(raw.checkedAt) ||
        raw.checkedAt < 1 || raw.checkedAt > Date.now() ||
        typeof raw.sourceVersion !== 'string' || raw.sourceVersion < bundled.sourceVersion) return bundled
    return { checkedAt: raw.checkedAt, sourceVersion: version(raw.sourceVersion), scales: candidates(raw.scales) }
  } catch { return bundled }
}

async function boundedJSON(response: Response): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('No registry data')
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0, text = ''
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) return JSON.parse(text + decoder.decode())
      bytes += chunk.value.length
      if (bytes > MAX_BYTES) throw new Error('Registry exceeds limit')
      text += decoder.decode(chunk.value, { stream: true })
    }
  } finally { void reader.cancel().catch(() => undefined) }
}

export async function refreshCatalog(
  current: Snapshot, getStorage: () => Pick<Storage, 'setItem'>, signal: AbortSignal, time = Date.now(),
): Promise<Snapshot> {
  if (current.checkedAt > 0 && time - current.checkedAt < GEAR_CHECK_INTERVAL) return current
  const response = await fetch(GEAR_SOURCE, { signal, credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error' })
  if (!response.ok) throw new Error('Registry unavailable')
  const fresh = parseRegistry(await boundedJSON(response), time)
  if (fresh.sourceVersion < current.sourceVersion || signal.aborted) throw new Error('Registry downgrade or cancelled update')
  try { getStorage().setItem(KEY, JSON.stringify(fresh)) } catch { /* Use the validated snapshot for this view. */ }
  return fresh
}
