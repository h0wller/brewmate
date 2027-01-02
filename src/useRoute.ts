import { useMemo, useSyncExternalStore } from 'react'
import { formatRoute, parseRoute } from './route'
import type { Route } from './route'
import { canLeaveRoom } from './cupping/roomActivity'

// The URL may change before its hashchange event. Render only an accepted route.
let acceptedHash = typeof location === 'undefined' ? '' : location.hash
// Presentation may distinguish explicitly admitted in-app navigation from browser
// history without changing any guard, position, hash or route publication.
let acceptedNavigationKind: 'initial' | 'internal' | 'history' = 'initial'
export const getAcceptedNavigationKind = () => acceptedNavigationKind
type DraftKind = 'recipe' | 'water' | 'cup'
let draftGuard: { kind: DraftKind; guard: () => boolean } | undefined
export function registerDraftExitGuard(kind: DraftKind, guard: () => boolean) {
  const registration = { kind, guard }
  draftGuard = registration
  return () => { if (draftGuard === registration) draftGuard = undefined }
}
export const registerRecipeExitGuard = (guard: () => boolean) => registerDraftExitGuard('recipe', guard)
const canLeaveDraft = (recipeWriteConfirmed = false) =>
  (recipeWriteConfirmed && draftGuard?.kind === 'recipe') || (draftGuard?.guard() ?? true)

// A position proves relative direction only within a chain created by this
// document's own pushState calls. Never infer order for legacy/unknown entries.
const positionKey = 'bmRoutePosition'
const documentKey = typeof window === 'undefined' ? '' : globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36)
type Position = { document: string; chain: number; depth: number }
let nextChain = 0
const freshPosition = (): Position => ({ document: documentKey, chain: ++nextChain, depth: 0 })
let acceptedPosition = freshPosition()
function readPosition(): Position | undefined {
  const p = history.state?.[positionKey]
  if (p?.document !== documentKey || !Number.isSafeInteger(p.chain) || !Number.isSafeInteger(p.depth)) return
  return p
}
function samePosition(a: Position | undefined, b: Position | undefined) {
  return a?.chain === b?.chain && a?.depth === b?.depth
}
function stamp(position: Position, hash: string = location.hash) {
  history.replaceState({ ...history.state, [positionKey]: position }, '', hash || location.pathname + location.search)
}

let restoring: { rejectedHash: string; rejectedPosition: Position; timeout: ReturnType<typeof setTimeout> } | undefined
function clearRestoration() {
  if (restoring) clearTimeout(restoring.timeout)
  restoring = undefined
}
function stayInPlace() {
  clearRestoration()
  // The incoming slot's real order is unknown. Keep the editor and URL in
  // agreement, invalidating its old tag rather than creating a false index.
  acceptedPosition = freshPosition()
  stamp(acceptedPosition, acceptedHash)
}
function restoreKnownPosition(incoming: Position, delta: number) {
  restoring = {
    rejectedHash: location.hash,
    rejectedPosition: incoming,
    timeout: setTimeout(() => {
      if (!restoring) return
      stayInPlace()
      window.dispatchEvent(new HashChangeEvent('hashchange'))
    }, 1000),
  }
  history.go(-delta)
}

const subscribe = (cb: () => void) => {
  const sync = () => {
    const incoming = readPosition()
    if (restoring) {
      if (location.hash === acceptedHash && samePosition(incoming, acceptedPosition)) clearRestoration()
      else if (location.hash === restoring.rejectedHash && samePosition(incoming, restoring.rejectedPosition)) return
      else {
        // The browser did not return to the proven destination (e.g. skipped
        // a slot). Recover now, rather than leaving navigation suppressed.
        stayInPlace()
      }
    } else if (location.hash !== acceptedHash) {
      if (!canLeaveRoom()) stayInPlace()
      else if (!canLeaveDraft()) {
        if (incoming?.chain === acceptedPosition.chain && incoming.depth !== acceptedPosition.depth) {
          restoreKnownPosition(incoming, incoming.depth - acceptedPosition.depth)
          return
        }
        stayInPlace()
      } else {
        acceptedHash = location.hash
        acceptedNavigationKind = 'history'
        acceptedPosition = incoming ?? freshPosition()
        stamp(acceptedPosition)
      }
    } else {
      // Back/Forward through two identical hashes can change the position
      // without firing hashchange. popstate also reaches this branch.
      acceptedPosition = incoming ?? freshPosition()
      if (!incoming) stamp(acceptedPosition)
    }
    cb()
  }
  window.addEventListener('popstate', sync)
  window.addEventListener('hashchange', sync)
  sync()
  return () => {
    window.removeEventListener('popstate', sync)
    window.removeEventListener('hashchange', sync)
  }
}

export function useRoute(): Route {
  const hash = useSyncExternalStore(subscribe, () => acceptedHash, () => '')
  return useMemo(() => parseRoute(hash), [hash])
}

// Only this document's own pushState chain (or the internal fallback) proves
// that Back will reach the recipe draft guard. A prior document may unload us.
export function canDeferRecipeBackConfirmation() {
  return draftGuard?.kind === 'recipe' && !restoring && location.hash === acceptedHash &&
    (history.length <= 1 || (acceptedPosition.depth > 0 && samePosition(readPosition(), acceptedPosition)))
}

/* «Назад»: шаг по истории, а если приложение открыли сразу на этом экране
   (истории нет) — переход на запасной маршрут, а не выход из приложения */
export function goBack(fallback: Route) {
  if (restoring) return
  if (history.length > 1) history.back()
  else navigate(fallback, { replace: true })
}

/* replace: true — заменить текущую запись истории (после сохранения/удаления),
   чтобы «Назад» не возвращал на уже недействительный экран */
export function navigate(r: Route, opts: { replace?: boolean; recipeWriteConfirmed?: boolean } = {}) {
  const h = formatRoute(r)
  if (restoring || location.hash === h || !canLeaveRoom() || !canLeaveDraft(opts.recipeWriteConfirmed)) return
  acceptedHash = h
  acceptedNavigationKind = 'internal'
  if (opts.replace) stamp(acceptedPosition, h)
  else {
    acceptedPosition = { ...acceptedPosition, depth: acceptedPosition.depth + 1 }
    history.pushState({ ...history.state, [positionKey]: acceptedPosition }, '', h)
  }
  window.dispatchEvent(new HashChangeEvent('hashchange'))
}
