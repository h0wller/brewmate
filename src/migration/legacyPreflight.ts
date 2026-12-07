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

/** Diagnostic only; a clean report is not permission to migrate. */
export function inspectLegacyConflicts(_capture: CapturedLegacySource): LegacyConflict[] {
  return []
}
