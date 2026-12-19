import { formatRoute } from '../route'

/** Invitation identifiers only; never put host or participant credentials in a URL. */
export function roomInvite(origin: string, id: string): string {
  const url = new URL(origin)
  const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost'
  if (url.origin !== origin || (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')))
    throw new Error('Для приглашения нужен адрес BrewMate.')
  if (!/^[a-f0-9]{32}$/.test(id)) throw new Error('Неверный номер комнаты.')
  return origin + '/' + formatRoute({ name: 'cupping-room', id })
}
