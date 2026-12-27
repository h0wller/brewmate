import { useEffect, useId, useRef } from 'react'
import { mountLivingEnso } from './livingEnsoRig.js'
import './livingEnsoCue.css'
import {loadSkillLevel, showHints} from './level'

/** One finite gesture from actual application state. No timer or storage writes. */
export function LivingEnsoCue({anchor, scene, enabled, stay = false}: {
  anchor: React.RefObject<HTMLElement | null>; scene: string; enabled: boolean
  /** Rest beside the anchor after the gesture instead of leaving. */
  stay?: boolean
}) {
  const instanceId = 'living-' + useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const active = enabled && showHints(loadSkillLevel())
  const rig = useRef<ReturnType<typeof mountLivingEnso> | null>(null)
  useEffect(() => {
    if (!active) return
    const mounted = mountLivingEnso(() => anchor.current, instanceId, stay)
    rig.current = mounted
    return () => { mounted.dispose(); rig.current = null }
  }, [active, anchor, instanceId, stay])
  useEffect(() => { rig.current?.update(scene) }, [scene, active])
  return null
}
