import { DATA_KEYS } from '../storage'
import { activeBrewSessionKey } from '../brewlog/activeSession'

/** Read-only migration preflight spike. Not wired to the application. */
export type LegacySourceReader = Pick<Storage, 'length' | 'key' | 'getItem'>
export type LegacyPreflight =
  | { status: 'captured'; entries: { key: string; raw: string | null }[] }
  | { status: 'blocked'; reason: 'active_session' | 'read_failed' | 'source_changed' | 'invalid_json' }

const activePrefix = activeBrewSessionKey('')

/** Scan key names only: never read a draft, credentials or unrelated values.
 * A corrupt/orphaned draft still needs explicit resolution before migration. */
function scanActiveSessions(source: LegacySourceReader): 'active_session' | 'source_changed' | null {
  const count = source.length
  const seen = new Set<string>()
  for (let i = 0; i < count; i++) {
    const key = source.key(i)
    if (key === null || seen.has(key)) return 'source_changed'
    if (key.startsWith(activePrefix)) return 'active_session'
    seen.add(key)
  }
  return source.length === count ? null : 'source_changed'
}

/**
 * Capture the allowlisted persisted values without decoding/re-encoding them.
 * Missing values remain null; an actual stored string "null" remains a string.
 * Two matching reads and three draft scans detect observed changes, but cannot
 * establish an atomic snapshot against noncooperating old clients (including
 * ABA writes). This is only JSON syntax checking, not semantic validation or
 * permission to activate a new authoritative dataset. Do not log the entries.
 */
export function captureLegacySource(source: LegacySourceReader): LegacyPreflight {
  try {
    const before = scanActiveSessions(source)
    if (before) return { status: 'blocked', reason: before }

    const entries = DATA_KEYS.map(key => ({ key, raw: source.getItem(key) }))
    const between = scanActiveSessions(source)
    if (between) return { status: 'blocked', reason: between }

    const reread = DATA_KEYS.map(key => source.getItem(key))
    const after = scanActiveSessions(source)
    if (after) return { status: 'blocked', reason: after }

    if (entries.some((entry, i) => entry.raw !== reread[i])) {
      return { status: 'blocked', reason: 'source_changed' }
    }

    try {
      for (const { raw } of entries) {
        if (raw !== null) JSON.parse(raw)
      }
    } catch {
      return { status: 'blocked', reason: 'invalid_json' }
    }

    return { status: 'captured', entries }
  } catch {
    // No error details or partial snapshot: storage exceptions can contain data.
    return { status: 'blocked', reason: 'read_failed' }
  }
}

type CapturedLegacySource = Extract<LegacyPreflight, { status: 'captured' }>
export type LegacyConflict = {
  key: string
  index?: number
  code: 'invalid_collection' | 'invalid_id' | 'invalid_revision' | 'invalid_markers' |
    'duplicate_id' | 'marker_covers_record' | 'record_newer_than_marker'
}

// These are the six collections that mergeData filters by the shared
// deletion map. Photo profiles and the grinder have different identity rules;
// extraction records are immutable observations with their own parent checks.
const sharedCollections = [
  'brewmate.recipes.v1',
  'brewmate.cupping.v1',
  'brewmate.beans.v1',
  'brewmate.logs.v1',
  'brewmate.grindchecks.v1',
  'brewmate.dial-in-profiles.v1',
] as const
const markerKey = 'brewmate.deleted.v1'

function objectValue(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function finiteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * Read-only partial diagnostic of shared IDs and deletion markers.
 * Report only key/index/code, never user values or record IDs. A covered
 * record may be a legitimate retained copy; a newer record may be intentional
 * or stale intent. Neither finding authorizes deletion, repair or restoration.
 * Other identity/measurement rules and atomic capture are out of scope.
 * A clean report is not permission to migrate.
 */
export function inspectLegacyConflicts(capture: CapturedLegacySource): LegacyConflict[] {
  const values = new Map(capture.entries.map(entry => [entry.key, entry.raw]))
  const findings: LegacyConflict[] = []
  const read = (key: string, missing: unknown): unknown => {
    const raw = values.get(key)
    if (raw === null || raw === undefined) return missing
    try { return JSON.parse(raw) as unknown }
    catch { return undefined }
  }
  const rawMarkers = read(markerKey, {})
  let markers: Record<string, unknown> | undefined
  if (objectValue(rawMarkers) && Object.values(rawMarkers).every(finiteNumber)) {
    markers = rawMarkers
  } else {
    findings.push({ key: markerKey, code: 'invalid_markers' })
  }

  const seen = new Set<string>()
  for (const key of sharedCollections) {
    const collection = read(key, [])
    if (!Array.isArray(collection)) {
      findings.push({ key, code: 'invalid_collection' })
      continue
    }
    collection.forEach((value: unknown, index: number) => {
      if (!objectValue(value) || typeof value.id !== 'string' || !value.id.trim()) {
        findings.push({ key, index, code: 'invalid_id' })
        return
      }
      if (seen.has(value.id)) findings.push({ key, index, code: 'duplicate_id' })
      seen.add(value.id)

      // Dial-in profiles use savedAt; other collections use updatedAt.
      // sanitizeChecks replaces an absent GrindCheck updatedAt with at, so merge
      // compares a legacy check by at. For the rest an absent updatedAt has
      // historically meant zero, not an observed time.
      const revision = key === 'brewmate.dial-in-profiles.v1'
        ? value.savedAt
        : key === 'brewmate.grindchecks.v1' && !Object.hasOwn(value, 'updatedAt')
          ? value.at
          : Object.hasOwn(value, 'updatedAt') ? value.updatedAt : 0
      if (!finiteNumber(revision)) {
        findings.push({ key, index, code: 'invalid_revision' })
        return
      }
      if (markers && Object.hasOwn(markers, value.id)) {
        const marker = markers[value.id]
        if (finiteNumber(marker)) findings.push({
          key, index, code: revision > marker ? 'record_newer_than_marker' : 'marker_covers_record',
        })
      }
    })
  }
  return findings
}
