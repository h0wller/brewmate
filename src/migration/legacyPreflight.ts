/** Read-only migration preflight spike. Not wired to the application. */
export type LegacySourceReader = Pick<Storage, 'length' | 'key' | 'getItem'>
export type LegacyPreflight =
  | { status: 'captured'; entries: { key: string; raw: string | null }[] }
  | { status: 'blocked'; reason: 'active_session' | 'read_failed' | 'source_changed' | 'invalid_json' }

export function captureLegacySource(_source: LegacySourceReader): LegacyPreflight {
  // Test-first scaffold. No source reads or writes until implementation.
  return { status: 'blocked', reason: 'read_failed' }
}
