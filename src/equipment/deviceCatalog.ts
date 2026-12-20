import { boundedJSON } from '../boundedJSON'
import seed from './coffeejsonSeed.json'
import { parseEquipmentRegistry, parseEquipmentSeed, type RegistrySnapshot } from './registrySnapshot.mjs'

export const GEAR_SOURCE = 'https://coffeejson.org/registries/gear.json'
export const GEAR_CHECK_INTERVAL = 24 * 60 * 60_000
const MAX_BYTES = 256 * 1024
const KEY = 'brewmate.equipment-catalog.v2'

type Snapshot = RegistrySnapshot & { checkedAt: number }
const bundled: Snapshot = { ...parseEquipmentSeed(seed), checkedAt: 0 }

export function parseRegistry(raw: unknown, checkedAt: number): Snapshot {
  return { ...parseEquipmentRegistry(raw), checkedAt }
}

export function cachedCatalog(getStorage: () => Pick<Storage, 'getItem'>): Snapshot {
  try {
    const raw = JSON.parse(getStorage().getItem(KEY) ?? 'null')
    if (!raw || typeof raw.checkedAt !== 'number' || !Number.isSafeInteger(raw.checkedAt) ||
        raw.checkedAt < 1 || raw.checkedAt > Date.now() ||
        typeof raw.sourceVersion !== 'string' || raw.sourceVersion < bundled.sourceVersion) return bundled
    return { ...parseEquipmentSeed(raw), checkedAt: raw.checkedAt }
  } catch { return bundled }
}

export async function refreshCatalog(
  current: Snapshot, getStorage: () => Pick<Storage, 'setItem'>, signal: AbortSignal, time = Date.now(),
): Promise<Snapshot> {
  if (current.checkedAt > 0 && time - current.checkedAt < GEAR_CHECK_INTERVAL) return current
  const response = await fetch(GEAR_SOURCE, { signal, credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error' })
  if (!response.ok) throw new Error('Registry unavailable')
  const fresh = parseRegistry(await boundedJSON(response, MAX_BYTES), time)
  if (fresh.sourceVersion < current.sourceVersion || signal.aborted) throw new Error('Registry downgrade or cancelled update')
  try { getStorage().setItem(KEY, JSON.stringify(fresh)) } catch { /* Use the validated snapshot for this view. */ }
  return fresh
}
