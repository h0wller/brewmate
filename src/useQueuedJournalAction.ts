import { useLayoutEffect, useRef, useState } from 'react'
import { withJournalMutation } from './journalMutation'

/** Screen-bound intent: leaving cancels waiting, not an already committed write.
 * Both the mutation and its success handling are synchronous after lock grant.
 * Confirmed measurement saves deliberately use their own immutable retry path. */
export function useQueuedJournalAction() {
  const active = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  useLayoutEffect(() => {
    const cancel = () => {
      const previous = active.current
      active.current = null
      previous?.abort()
    }
    const routeChanged = () => {
      if (!active.current) return
      cancel()
      setBusy(false)
    }
    window.addEventListener('hashchange', routeChanged)
    return () => {
      window.removeEventListener('hashchange', routeChanged)
      cancel()
    }
  }, [])

  async function run<T>(operation: () => T, onResult: (result: T) => void, onError: (error: unknown) => void) {
    if (active.current) return
    const token = new AbortController()
    const hash = location.hash
    active.current = token
    const current = () => active.current === token && !token.signal.aborted && location.hash === hash
    setBusy(true)
    try {
      await withJournalMutation(() => {
        if (!current()) return
        const result = operation()
        if (current()) onResult(result)
      }, token.signal)
    } catch (error) {
      if (current()) onError(error)
    } finally {
      if (active.current === token) {
        active.current = null
        setBusy(false)
      }
    }
  }

  return { busy, run }
}
