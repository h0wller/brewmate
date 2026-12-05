export type ActiveBrewLockState = 'acquired' | 'busy'

export function activeBrewSessionLockName(recipeId: string): string {
  return `brewmate:active-brew:${encodeURIComponent(recipeId)}`
}

/*
 * Web Locks are cross-tab, so two requests from the same tab can race each
 * other (notably React StrictMode's double-mounted effect). Queue requests per
 * tab and lock name: the second waits for the first to settle instead of
 * receiving a false "busy" from its own tab.
 */
const lockQueues = new WeakMap<object, Map<string, Promise<void>>>()

function enqueueLockRequest<T>(
  manager: object,
  name: string,
  task: () => Promise<T>,
): Promise<T> {
  let queues = lockQueues.get(manager)
  if (!queues) {
    queues = new Map()
    lockQueues.set(manager, queues)
  }
  const queue = queues
  const previous = queue.get(name) ?? Promise.resolve()
  const next = previous.then(task)
  const settled = next.then(() => undefined, () => undefined)
  queue.set(name, settled)
  void settled.then(() => {
    if (queue.get(name) === settled) queue.delete(name)
  })
  return next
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

  const name = activeBrewSessionLockName(recipeId)
  try {
    void enqueueLockRequest(manager, name, async () => {
      if (cancelled) return
      await manager.request(
        name,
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
      )
    }).catch(error => {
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
