import { useMemo, useSyncExternalStore } from 'react'
import { formatRoute, parseRoute } from './route'
import type { Route } from './route'
import { canLeaveRoom } from './cupping/roomActivity'

// The URL may change before its hashchange event. Render only an accepted route.
let acceptedHash = typeof location === 'undefined' ? '' : location.hash

const subscribe = (cb: () => void) => {
  const sync = () => {
    if (location.hash !== acceptedHash) {
      if (!canLeaveRoom()) history.replaceState(history.state, '', acceptedHash || location.pathname + location.search)
      else acceptedHash = location.hash
    }
    cb()
  }
  window.addEventListener('hashchange', sync)
  sync()
  return () => window.removeEventListener('hashchange', sync)
}

export function useRoute(): Route {
  const hash = useSyncExternalStore(subscribe, () => acceptedHash, () => '')
  return useMemo(() => parseRoute(hash), [hash])
}

/* «Назад»: шаг по истории, а если приложение открыли сразу на этом экране
   (истории нет) — переход на запасной маршрут, а не выход из приложения */
export function goBack(fallback: Route) {
  if (history.length > 1) history.back()
  else navigate(fallback, { replace: true })
}

/* replace: true — заменить текущую запись истории (после сохранения/удаления),
   чтобы «Назад» не возвращал на уже недействительный экран */
export function navigate(r: Route, opts: { replace?: boolean } = {}) {
  const h = formatRoute(r)
  if (location.hash === h || !canLeaveRoom()) return
  acceptedHash = h
  if (opts.replace) {
    history.replaceState(null, '', h)
    window.dispatchEvent(new HashChangeEvent('hashchange'))
  } else {
    location.hash = h
  }
}
