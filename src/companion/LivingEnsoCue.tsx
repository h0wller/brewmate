import { createContext, useCallback, useContext, useId, useLayoutEffect, useMemo, useRef, useSyncExternalStore, type ReactNode, type RefObject } from 'react'
import { mountLivingEnso } from './livingEnsoRig.js'
import './livingEnsoCue.css'
import { loadSkillLevel, showHints, SKILL_LEVEL_CHANGED } from './level'

type Cue = { id: string; route: string; anchor: RefObject<HTMLElement | null>; scene: string; stay: boolean }
type LivingContext = { route: string; active: boolean; dock: RefObject<HTMLSpanElement | null>; register: (cue: Cue) => () => void }
const Context = createContext<LivingContext | null>(null)

function subscribeLevel(refresh: () => void) {
  window.addEventListener('storage', refresh)
  window.addEventListener(SKILL_LEVEL_CHANGED, refresh)
  return () => {
    window.removeEventListener('storage', refresh)
    window.removeEventListener(SKILL_LEVEL_CHANGED, refresh)
  }
}

/** One rig for the mounted application, and one semantic request at a time. */
export function LivingEnsoProvider({ route, children }: { route: string; children: ReactNode }) {
  const skill = useSyncExternalStore(subscribeLevel, loadSkillLevel, () => 'enthusiast' as const)
  const active = document.documentElement.dataset.recipeStudy === 'recipe32' && showHints(skill)
  const dock = useRef<HTMLSpanElement>(null)
  const cues = useRef(new Map<string, Cue>())
  const chosen = useRef<Cue | undefined>(undefined)
  const currentRoute = useRef(route)
  const rig = useRef<ReturnType<typeof mountLivingEnso> | null>(null)
  const id = 'living-' + useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const refresh = useCallback(() => {
    const candidates = [...cues.current.values()].filter(c => c.route === currentRoute.current && c.scene)
    // The reserved current decision wins over an older comparison observation.
    chosen.current = candidates.find(c => c.stay && c.scene.startsWith('proposal:'))
      ?? candidates.find(c => c.stay) ?? candidates[0]
    const c = chosen.current
    rig.current?.update(c ? JSON.stringify([c.route, c.id, c.scene]) : '', c?.stay ?? false)
  }, [])
  const register = useCallback((cue: Cue) => {
    cues.current.set(cue.id, cue)
    refresh()
    return () => {
      if (cues.current.get(cue.id) === cue) cues.current.delete(cue.id)
      refresh()
    }
  }, [refresh])
  useLayoutEffect(() => {
    if (!active) return
    const mounted = mountLivingEnso(() => chosen.current?.anchor.current ?? null, id, () => dock.current)
    rig.current = mounted
    refresh()
    return () => { rig.current = null; mounted.dispose() }
  }, [active, id, refresh])
  useLayoutEffect(() => {
    currentRoute.current = route
    refresh()
  }, [route, refresh])
  const context = useMemo(() => ({ route, active, dock, register }), [route, active, register])
  return <Context.Provider value={context}>{children}</Context.Provider>
}

/** Non-interactive reserved resting surface; not an extra navigation action. */
export function LivingEnsoDock() {
  const context = useContext(Context)
  return context?.active ? <span data-enso-dock="" ref={context.dock} aria-hidden="true" /> : null
}

/** Request a gesture from actual application state. No timer or storage writes. */
export function LivingEnsoCue({anchor, scene, enabled, stay = false}: {
  anchor: RefObject<HTMLElement | null>; scene: string; enabled: boolean; stay?: boolean
}) {
  const id = useId()
  const context = useContext(Context)
  useLayoutEffect(() => {
    if (!context?.active || !enabled || !scene) return
    return context.register({ id, route: context.route, anchor, scene, stay })
  }, [context, anchor, scene, enabled, id, stay])
  return null
}
