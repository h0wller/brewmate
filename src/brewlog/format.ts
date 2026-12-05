import type { BrewLog } from '../types'

export const stars = (n?: number) => (n ? '★'.repeat(n) + '☆'.repeat(5 - n) : '')

/** Вес в строке журнала: сохранённое значение finalG (последняя точка кривой), округлённое до грамма, или план waterG, явно помеченный. */
export const journalWeight = (l: BrewLog): string =>
  l.finalG !== undefined ? `${Math.round(l.finalG)} г` : `план ${l.waterG} г`

export const fmtDate = (ts: number) =>
  new Date(ts).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
