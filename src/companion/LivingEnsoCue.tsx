import { useEffect, useId, useRef } from 'react'
import { mountLivingEnso } from './livingEnsoRig.js'
import './livingEnsoCue.css'

/** One finite gesture from actual application state. No timer or storage writes. */
export function LivingEnsoCue({anchor, scene, enabled}: {
  anchor: React.RefObject<HTMLElement | null>; scene: string; enabled: boolean
}) {
  const instanceId = 'living-' + useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const rig = useRef<ReturnType<typeof mountLivingEnso> | null>(null)
  useEffect(() => {
    if (!enabled) return
    const mounted = mountLivingEnso(() => anchor.current, instanceId)
    rig.current = mounted
    return () => { mounted.dispose(); rig.current = null }
  }, [enabled, anchor, instanceId])
  useEffect(() => { rig.current?.update(scene) }, [scene, enabled])
  return null
}
