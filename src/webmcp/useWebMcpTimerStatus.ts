import { useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { getWebMcpContext, registerBrewStatusTool, type BrewStatusSnapshot } from './brewStatus'

type Consent = { enabled: boolean; failed: boolean }
const defaultConsent: Consent = { enabled:false, failed:false }
let consent = defaultConsent
const listeners = new Set<() => void>()

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
const readConsent = () => consent
const serverConsent = () => defaultConsent

function updateConsent(next: Consent) {
  if (consent.enabled === next.enabled && consent.failed === next.failed) return
  if (typeof window !== 'undefined') {
    window.removeEventListener('pagehide', revoke)
    if (next.enabled) window.addEventListener('pagehide', revoke, {once:true})
  }
  consent = next
  for (const listener of [...listeners]) listener()
}

function revoke() { updateConsent(defaultConsent) }

/** Explicit user control, in memory only. Reload, pagehide and opt-out revoke it. */
export function setTimerReadConsent(enabled: boolean) {
  if (enabled && !getWebMcpContext()) return
  updateConsent({enabled, failed:false})
}

export const useTimerReadConsent = () => useSyncExternalStore(subscribe, readConsent, serverConsent)

export function useWebMcpTimerStatus(snapshot: BrewStatusSnapshot) {
  const {enabled} = useTimerReadConsent()
  const latest = useRef(snapshot)
  // Refresh from committed React state; do not observe/advance the clock or persist anything.
  useLayoutEffect(() => {
    if (enabled) latest.current = snapshot
  })
  useLayoutEffect(() => {
    if (!enabled || !snapshot.canRead) return
    const context = getWebMcpContext()
    if (!context) { updateConsent({enabled:false, failed:true}); return }
    return registerBrewStatusTool(context, () => latest.current,
      () => consent.enabled && latest.current.canRead && !!getWebMcpContext() &&
        document.visibilityState === 'visible',
      () => updateConsent({enabled:false, failed:true}))
    // Register for the mounted, owned timer, not every tick.
  }, [enabled, snapshot.canRead])
}
