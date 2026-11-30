export type ActiveBrewLockState = 'acquired' | 'busy'

export function activeBrewSessionLockName(recipeId: string): string {
  return `brewmate:active-brew:${encodeURIComponent(recipeId)}`
}

/**
 * Hold an exclusive, non-queuing Web Lock for as long as a timer screen owns
 * the recipe session. A second tab receives "busy" instead of sharing the
 * same localStorage draft.
 *
 * The returned cleanup function is safe to call before or after acquisition.
 */
export function holdBrewSessionLock(
  manager: Pick<LockManager, 'request'>,
  recipeId: string,
  onState: (state: ActiveBrewLockState) => void,
  onError: (error: unknown) => void,
): () => void {
  let cancelled = false
  let acquired = false
  let unlock: (() => void) | null = null
  const held = new Promise<void>(resolve => { unlock = resolve })

  try {
    void manager.request(
      activeBrewSessionLockName(recipeId),
      { mode: 'exclusive', ifAvailable: true },
      async lock => {
        if (cancelled) return
        if (!lock) {
          onState('busy')
          return
        }

        acquired = true
        onState('acquired')
        await held
        acquired = false
      },
    ).catch(error => {
      if (!cancelled) onError(error)
    })
  } catch (error) {
    if (!cancelled) onError(error)
  }

  return () => {
    cancelled = true
    if (acquired) unlock?.()
  }
}
