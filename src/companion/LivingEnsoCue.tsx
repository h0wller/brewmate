import { createContext, useCallback, useContext, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react'
import { mountLivingEnso } from './livingEnsoRig.js'
import './livingEnsoCue.css'
import { formatRoute, parseRoute } from '../route'
import { loadSkillLevel, showHints, SKILL_LEVEL_CHANGED } from './level'

type Cue = { id: string; route: string; anchor: RefObject<HTMLElement | null>; scene: string; stay: boolean }
type Help = { id: string; route: string; anchor: RefObject<HTMLElement | null> }
type LivingContext = {
  route: string; active: boolean; dock: RefObject<HTMLSpanElement | null>
  dockAction: boolean; focusContext: () => void
  register: (cue: Cue) => () => void; registerHelp: (help: Help) => () => void
}
function visibleFocusTarget(target: HTMLElement | null | undefined) {
  return target?.isConnected && !target.closest('[hidden],[inert],[aria-hidden="true"],details:not([open])') &&
    target.getClientRects().length > 0 && getComputedStyle(target).visibility === 'visible' ? target : null
}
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
  const helps = useRef(new Map<string, Help>())
  const [hasContext, setHasContext] = useState(false)
  const [parked, setParked] = useState(false)
  const currentRoute = useRef(route)
  const rig = useRef<ReturnType<typeof mountLivingEnso> | null>(null)
  const id = 'living-' + useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const resolveTarget = useCallback(() => {
    const cue = chosen.current
    if (cue?.route === currentRoute.current && cue.scene) {
      // The exact semantic target already used by the authored gesture, not a
      // global query which could find a stale or unrelated route.
      const target = visibleFocusTarget(cue.anchor.current?.querySelector<HTMLElement>('[data-enso-target]'))
      if (target) return target
    }
    for (const help of helps.current.values()) {
      if (help.route !== currentRoute.current) continue
      const target = visibleFocusTarget(help.anchor.current)
      if (target) return target
    }
    return null
  }, [])
  const refresh = useCallback(() => {
    const candidates = [...cues.current.values()].filter(c => c.route === currentRoute.current && c.scene)
    // The reserved current decision wins over an older comparison observation.
    chosen.current = candidates.find(c => c.stay && c.scene.startsWith('proposal:'))
      ?? candidates.find(c => c.stay) ?? candidates[0]
    const c = chosen.current
    setHasContext(!!resolveTarget())
    rig.current?.update(c ? JSON.stringify([c.route, c.id, c.scene]) : '', c?.stay ?? false)
  }, [resolveTarget])
  const focusContext = useCallback(() => {
    // Revalidate at activation: a timer may have paused or advanced; a cup
    // decision or hint may have been dismissed; the route may have changed.
    // The URL can change before the accepted React route commits. Do not
    // remove valid context just because a draft navigation may be rejected.
    if (formatRoute(parseRoute(window.location.hash)) !== currentRoute.current) return
    const target = resolveTarget()
    if (!target) { setHasContext(false); return }
    // Real context can be a heading or status text, not a clickable command.
    const temporaryTabStop = !target.hasAttribute('tabindex') && target.tabIndex < 0
    if (temporaryTabStop) {
      target.setAttribute('tabindex', '-1')
      target.addEventListener('blur', () => {
        if (target.getAttribute('tabindex') === '-1') target.removeAttribute('tabindex')
      }, { once: true })
    }
    target.focus({preventScroll: true})
    target.scrollIntoView({block: 'center', inline: 'nearest', behavior: 'instant'})
  }, [resolveTarget])
  const register = useCallback((cue: Cue) => {
    cues.current.set(cue.id, cue)
    refresh()
    return () => {
      if (cues.current.get(cue.id) === cue) cues.current.delete(cue.id)
      refresh()
    }
  }, [refresh])
  const registerHelp = useCallback((help: Help) => {
    helps.current.set(help.id, help)
    refresh()
    return () => {
      if (helps.current.get(help.id) === help) helps.current.delete(help.id)
      refresh()
    }
  }, [refresh])
  useLayoutEffect(() => {
    if (!active) return
    const mounted = mountLivingEnso(() => chosen.current?.anchor.current ?? null, id, () => dock.current, placement => {
      setParked(placement === 'dock')
      setHasContext(!!resolveTarget())
    })
    rig.current = mounted
    refresh()
    return () => { rig.current = null; mounted.dispose() }
  }, [active, id, refresh, resolveTarget])
  useLayoutEffect(() => {
    currentRoute.current = route
    refresh()
  }, [route, refresh])
  // Native disclosure may reveal a mounted hint without a React rerender.
  useLayoutEffect(() => {
    const onToggle = () => setHasContext(!!resolveTarget())
    document.addEventListener('toggle', onToggle, true)
    return () => document.removeEventListener('toggle', onToggle, true)
  }, [resolveTarget])
  const dockAction = active && hasContext && parked
  const context = useMemo(() => ({ route, active, dock, register, registerHelp, dockAction, focusContext }),
    [route, active, register, registerHelp, dockAction, focusContext])
  return <Context.Provider value={context}>{children}</Context.Provider>
}

/** Stationary dock control; moving artwork remains decorative. */
export function LivingEnsoDock() {
  const context = useContext(Context)
  return context?.active ? <span data-enso-dock="" ref={context.dock}>
    <button className="living-enso-dock-action" type="button" aria-label="Enso: перейти к текущей подсказке"
      disabled={!context.dockAction} hidden={!context.dockAction} onClick={context.focusContext} />
  </span> : null
}

/** Request a gesture from actual application state. No timer or storage writes. */
export function LivingEnsoCue({anchor, scene, enabled, stay = false}: {
  anchor: RefObject<HTMLElement | null>; scene: string; enabled: boolean; stay?: boolean
}) {
  const id = useId()
  const context = useContext(Context)
  const active = context?.active, route = context?.route, register = context?.register
  useLayoutEffect(() => {
    if (!active || !route || !register || !enabled || !scene) return
    return register({ id, route, anchor, scene, stay })
  }, [active, route, register, anchor, scene, enabled, id, stay])
  return null
}

/** Register actual rendered and non-dismissed help; it never creates a gesture. */
export function useLivingEnsoHelpTarget(anchor: RefObject<HTMLElement | null>, enabled: boolean) {
  const id = useId()
  const context = useContext(Context)
  const active = context?.active, route = context?.route, register = context?.registerHelp
  useLayoutEffect(() => {
    if (!active || !route || !register || !enabled) return
    return register({ id, route, anchor })
  }, [active, route, register, anchor, enabled, id])
}
