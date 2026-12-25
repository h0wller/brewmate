import { formatRoute, parseRoute } from '../route'

/** Invitation identifiers only; never put host or participant credentials in a URL. */
export function roomInvite(origin: string, id: string): string {
  const url = new URL(origin)
  const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost'
  if (url.origin !== origin || (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')))
    throw new Error('Для приглашения нужен адрес BrewMate.')
  if (!/^[a-f0-9]{32}$/.test(id)) throw new Error('Неверный номер комнаты.')
  return origin + '/' + formatRoute({ name: 'cupping-room', id })
}


/** Accept the exact local invitation format, not arbitrary text, another origin,
 * raw 32-hex credentials, queries, or additional path/hash segments. */
export function readRoomInvite(origin: string, value: string): string | null {
  try {
    const input = value.trim()
    const url = new URL(input)
    const route = parseRoute(url.hash)
    return route.name === 'cupping-room' && input === roomInvite(origin, route.id) ? route.id : null
  } catch { return null }
}
