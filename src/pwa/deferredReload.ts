export interface DeferredReloadController {
  onNeedReload(): void
  onTimerActivityChanged(): void
  isPending(): boolean
  subscribe(listener: () => void): () => void
}

/* The updated service worker may control a tab before the timer finishes.
   Keep the existing page alive until its local brewing session is safe to reload. */
export function createDeferredReloadController(
  isTimerActive: () => boolean,
  reload: () => void,
): DeferredReloadController {
  let pending = false
  let reloaded = false
  const listeners = new Set<() => void>()

  const setPending = (next: boolean) => {
    if (pending === next) return
    pending = next
    for (const listener of [...listeners]) listener()
  }
  const reloadOnce = () => {
    if (reloaded) return
    reloaded = true
    setPending(false)
    reload()
  }

  return {
    onNeedReload() {
      if (reloaded) return
      if (isTimerActive()) {
        setPending(true)
        return
      }
      reloadOnce()
    },
    onTimerActivityChanged() {
      if (pending && !isTimerActive()) reloadOnce()
    },
    isPending: () => pending,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}
