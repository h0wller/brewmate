/* Маршруты приложения (hash-роутер: работает без настройки сервера и в PWA).
   Чистые функции — без обращения к window, поэтому легко тестируются. */

export type Route =
  | { name: 'brew' }
  | { name: 'recipes' }
  | { name: 'timer'; id: string }
  | { name: 'edit'; id?: string; preset?: never }
  | { name: 'edit'; id?: never; preset: 'v60-starter' }
  | { name: 'settings' }
  | { name: 'pair'; id: string; token: string }
  | { name: 'grinder' }
  | { name: 'grind'; logId?: string }   // logId: проверка помола для записи журнала
  | { name: 'ai' }
  | { name: 'beans' }
  | { name: 'bean'; id: string }
  | { name: 'cupping' }
  | { name: 'session'; id: string }
  | { name: 'cupping-room'; id: string }
  | { name: 'journal' }
  | { name: 'entry'; id: string; intent?: 'dose-trial' }
  | { name: 'bench' }
  | { name: 'lab'; tool?: 'water' | 'glossary' | 'espresso' }

export type Tab = 'brew' | 'bean' | 'cup' | 'log' | 'bench'

export const tabOf = (r: Route): Tab => {
  switch (r.name) {
    case 'beans': case 'bean': return 'bean'
    case 'cupping': case 'session': case 'cupping-room': return 'cup'
    case 'journal': case 'entry': return 'log'
    case 'bench': return 'bench'
    case 'grind': return r.logId ? 'log' : 'brew'
    default: return 'brew'
  }
}

const dec = (s: string) => { try { return decodeURIComponent(s) } catch { return s } }

export function parseRoute(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(dec)
  const [a, b, c] = parts
  switch (a) {
    case 'recipes': return parts.length === 1 ? { name: 'recipes' } : { name: 'brew' }
    case 'settings': return { name: 'settings' }
    case 'pair': return parts.length === 3 && /^[a-f0-9]{32}$/.test(b) && /^[a-f0-9]{32}$/.test(c)
      ? { name: 'pair', id: b, token: c } : { name: 'brew' }
    case 'grinder': return { name: 'grinder' }
    case 'grind': return b ? { name: 'grind', logId: b } : { name: 'grind' }
    case 'ai': return { name: 'ai' }
    case 'bench': return { name: 'bench' }
    case 'lab': return b === 'water' || b === 'glossary' || b === 'espresso' ? { name: 'lab', tool: b } : { name: 'lab' }
    case 'first-brew': return parts.length === 1 ? { name: 'edit', preset: 'v60-starter' } : { name: 'brew' }
    case 'beans': return b ? { name: 'bean', id: b } : { name: 'beans' }
    case 'cupping-room': return parts.length === 2 && /^[a-f0-9]{32}$/.test(b)
      ? { name: 'cupping-room', id: b } : { name: 'cupping' }
    case 'cupping': return b ? { name: 'session', id: b } : { name: 'cupping' }
    case 'journal': return b ? (c === 'dose-trial' && parts.length === 3
      ? { name: 'entry', id: b, intent: 'dose-trial' } : { name: 'entry', id: b }) : { name: 'journal' }
    case 'brew':
      if (!b) return { name: 'brew' }
      if (b === 'new') return { name: 'edit' }
      return c === 'edit' ? { name: 'edit', id: b } : { name: 'timer', id: b }
    default: return { name: 'brew' }
  }
}

const enc = encodeURIComponent

export function formatRoute(r: Route): string {
  switch (r.name) {
    case 'brew': return '#/'
    case 'recipes': return '#/recipes'
    case 'timer': return `#/brew/${enc(r.id)}`
    case 'edit': return r.preset === 'v60-starter' ? '#/first-brew' : r.id ? `#/brew/${enc(r.id)}/edit` : '#/brew/new'
    case 'settings': return '#/settings'
    case 'pair': return `#/pair/${enc(r.id)}/${enc(r.token)}`
    case 'grinder': return '#/grinder'
    case 'grind': return r.logId ? `#/grind/${enc(r.logId)}` : '#/grind'
    case 'ai': return '#/ai'
    case 'beans': return '#/beans'
    case 'bean': return `#/beans/${enc(r.id)}`
    case 'cupping': return '#/cupping'
    case 'cupping-room': return `#/cupping-room/${enc(r.id)}`
    case 'session': return `#/cupping/${enc(r.id)}`
    case 'journal': return '#/journal'
    case 'entry': return `#/journal/${enc(r.id)}${r.intent === 'dose-trial' ? '/dose-trial' : ''}`
    case 'bench': return '#/bench'
    case 'lab': return r.tool ? `#/lab/${r.tool}` : '#/lab'
  }
}

/** The live shell groups legacy screens without changing their routes. */
export type ShellSection = 'today' | 'journal' | 'lab' | 'brew'
export function shellSectionOf(route: Route): ShellSection {
  switch (route.name) {
    case 'recipes': case 'timer': case 'edit': return 'brew'
    case 'journal': case 'entry': return 'journal'
    case 'grind': return route.logId ? 'journal' : 'lab'
    case 'beans': case 'bean': case 'cupping': case 'session': case 'cupping-room':
    case 'grinder': case 'bench': case 'lab': case 'settings': case 'pair': case 'ai': return 'lab'
    default: return 'today'
  }
}
