import { useCallback, useEffect, useRef, useState } from 'react'
import { connectR2 } from '../bt/difluidR2Connection'
import type { R2Connection, R2ConnectionState } from '../bt/difluidR2Connection'
import type { R2Result } from '../bt/difluidR2Session'

type CaptureState = R2ConnectionState | { kind: 'idle' } | { kind: 'connecting' } | { kind: 'arming' }
type ActiveCapture = { controller: AbortController; handle?: R2Connection }
const errorText = (error: unknown) => error instanceof Error ? error.message : 'Не удалось подключиться к R2.'

/** Lifetime is the keyed cup panel. Invalidate the token before cancelling;
 * a late chooser, GATT operation or old callback cannot revive this capture.
 */
export function useR2Capture(enabled: boolean) {
  const active = useRef<ActiveCapture | null>(null)
  const [state, setState] = useState<CaptureState>({ kind: 'idle' })
  const [identity, setIdentity] = useState<{ model: string; firmware: string } | null>(null)
  const [error, setError] = useState('')
  const [previousEnabled, setPreviousEnabled] = useState(enabled)
  // Reset only the render state when availability changes. A disabled capture
  // must not show a stale result even before the effect cleanup runs.
  if (previousEnabled !== enabled) {
    setPreviousEnabled(enabled)
    setState({ kind: 'idle' })
    setIdentity(null)
    setError('')
  }
  const dispose = useCallback(() => {
    const old = active.current
    active.current = null
    old?.controller.abort()
    old?.handle?.disconnect()
  }, [])
  const reset = useCallback(() => {
    dispose()
    setState({ kind: 'idle' })
    setIdentity(null)
    setError('')
  }, [dispose])
  // Lifecycle cleanup only invalidates the external handle. User events own
  // reset(); a StrictMode cleanup must not schedule extra state updates.
  useEffect(() => dispose, [enabled, dispose])

  const connect = async (discovery: 'standard' | 'service-filter' = 'standard') => {
    if (!enabled) return
    reset()
    const token: ActiveCapture = { controller: new AbortController() }
    active.current = token
    setState({ kind: 'connecting' })
    try {
      const handle = await connectR2({
        discovery,
        signal: token.controller.signal,
        onChange: next => {
          if (active.current === token && !token.controller.signal.aborted) setState(next)
        },
      })
      if (active.current !== token || token.controller.signal.aborted) { handle.disconnect(); return }
      token.handle = handle
      setIdentity({ model: handle.model, firmware: handle.firmware })
      setState(handle.getState())
    } catch (failure) {
      if (active.current !== token) return
      reset()
      setError(errorText(failure))
    }
  }
  const arm = async () => {
    const token = active.current
    if (!enabled || !token?.handle || token.handle.getState().kind !== 'ready') return
    setState({ kind: 'arming' })
    try {
      await token.handle.arm()
      if (active.current === token) setState(token.handle.getState())
    } catch (failure) {
      if (active.current !== token) return
      reset()
      setError(errorText(failure))
    }
  }
  const currentResult = (): { result: R2Result; identity: { model: string; firmware: string } } | null => {
    const token = active.current
    const handle = token?.handle
    if (!enabled || !handle || token.controller.signal.aborted) return null
    const live = handle.getState()
    return live.kind === 'complete' ? { result: live.result, identity: { model: handle.model, firmware: handle.firmware } } : null
  }
  return { state, identity, error, connect, arm, reset, currentResult }
}
