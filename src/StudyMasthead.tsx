import { LivingEnsoDock } from './companion/LivingEnsoCue'
import { useLayoutEffect, useRef } from 'react'
import type { Route } from './route'
import { getAcceptedNavigationKind } from './useRoute'

// Presentation-only stage grammar. This is a semantic position, not history depth
// or a claim that the earlier steps have been completed. No route/timer guard changes.
function stageOf(route: Route) {
  switch (route.name) {
    case 'beans': case 'bean': return 0
    case 'edit': case 'recipes': return 1
    case 'timer': return 2
    case 'entry': case 'journal': return 3
    default: return null
  }
}

export function StudyMasthead({ route, routeKey, showDock = true }: { route: Route; routeKey: string; showDock?: boolean }) {
  const stage = stageOf(route)
  const context = (() => {
    switch (route.name) {
      case 'brew': return 'Сегодня'
      case 'beans': return 'Зерно'
      case 'bean': return 'Пачка кофе'
      case 'edit': return route.id ? 'Рецепт' : 'Новый рецепт'
      case 'recipes': return 'Рецепты'
      case 'timer': return 'Заваривание'
      case 'entry': return 'Запись в журнале'
      case 'journal': return 'Журнал'
      case 'cupping': case 'session': case 'cupping-room': return 'Каппинг'
      case 'settings': return 'Настройки'
      case 'pair': return 'Синхронизация'
      case 'grinder': return 'Кофемолка'
      case 'grind': return 'Помол'
      case 'ai': return 'Энсо'
      case 'bench': return 'Лаборатория'
      case 'lab': return route.tool === 'water' ? 'Вода' : route.tool === 'glossary' ? 'Словарь' : 'Лаборатория'
    }
  })()
  const previous = useRef({ stage, name: route.name })
  useLayoutEffect(() => {
    const fromPage = previous.current
    const from = fromPage.stage
    previous.current = { stage, name: route.name }
    // New workflow pages start at their heading, rather than inheriting the
    // previous screen's disclosure scroll. Keep browser Back/Forward, journal
    // pair return and trial-specific heading autofocus entirely untouched.
    const handoff = (fromPage.name === 'bean' && route.name === 'edit') ||
      (fromPage.name === 'edit' && route.name === 'recipes') ||
      (fromPage.name === 'recipes' && route.name === 'timer') ||
      (fromPage.name === 'timer' && route.name === 'entry' && !route.intent) ||
      (fromPage.name === 'entry' && route.name === 'timer')
    if (handoff && getAcceptedNavigationKind() === 'internal' &&
        !document.querySelector('main')?.contains(document.activeElement)) window.scrollTo(0,0)
    if (from === null || stage === null || from === stage || stage === 2 ||
        matchMedia('(prefers-reduced-motion: reduce)').matches) return
    // Move only the incoming, live, non-measuring object. No screenshot or overlay,
    // no retained editor, no animation on clocks, and no focus changes.
    const selector = stage === 0 ? '.study-passport' : stage === 1 ? '.study-parameters' : '.log-view-plan'
    const object = document.querySelector<HTMLElement>(selector)
    if (!object || object.contains(document.activeElement) || typeof object.animate !== 'function') return
    const sign = stage > from ? 1 : -1
    const animation = object.animate([{ transform: `translateX(${sign * 10}px)` }, { transform: 'none' }],
      { duration: 260, easing: 'cubic-bezier(.2,.8,.2,1)' })
    const preference = matchMedia('(prefers-reduced-motion: reduce)')
    const stop = () => { if (preference.matches) animation.cancel() }
    preference.addEventListener('change', stop)
    return () => { animation.cancel(); preference.removeEventListener('change', stop) }
  }, [stage, routeKey, route.name])
  if (route.name === 'brew') return <span className="study-masthead today-study-badge"><LivingEnsoDock /></span>
  return <header className="study-masthead" aria-label="Контекст экрана">
    <span className="study-context-label">{context}</span>
    {showDock && <LivingEnsoDock />}
  </header>
}
