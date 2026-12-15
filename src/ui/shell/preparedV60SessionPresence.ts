export type PreparedV60SessionPresence = 'none' | 'present' | 'unknown'

type ReadonlySessionStorage = Pick<Storage, 'getItem' | 'length' | 'key'>

/** A conservative UI hint, not a lock or a transactional storage snapshot.
 * Supply the existing activeBrewSessionKey from brewlog/activeSession.
 * Never parse or repair a draft just to decide whether to show a shortcut.
 */
export function readPreparedV60SessionPresence(
  getStorage: () => ReadonlySessionStorage,
  recipeIds: readonly string[],
  activeBrewSessionKey: (recipeId: string) => string,
): PreparedV60SessionPresence {
  try {
    const storage = getStorage()
    const prefix = activeBrewSessionKey('')
    if (!prefix) return 'unknown'
    // Read only known draft keys, including drafts whose contents are invalid.
    for (const id of recipeIds) {
      if (storage.getItem(activeBrewSessionKey(id)) !== null) return 'present'
    }
    // A draft may belong to a recipe no longer in the current projection.
    // Inspect key names only, never unrelated stored values.
    const length = storage.length
    if (!Number.isSafeInteger(length) || length < 0) return 'unknown'
    const seen = new Set<string>()
    for (let i = 0; i < length; i++) {
      const key = storage.key(i)
      if (key === null || seen.has(key)) return 'unknown'
      if (key.startsWith(prefix)) return 'present'
      seen.add(key)
    }
    return storage.length === length ? 'none' : 'unknown'
  } catch {
    return 'unknown'
  }
}
