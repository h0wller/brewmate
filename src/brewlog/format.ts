import { planValue } from './repeatPlan'
import type { BrewLog } from '../types'

export const stars = (n?: number) => (n ? '★'.repeat(n) + '☆'.repeat(5 - n) : '')

/** Вес в строке журнала: сохранённое значение finalG (последняя точка кривой), округлённое до грамма, или план waterG, явно помеченный. */
export function journalWeight(log: BrewLog): string {
  if (typeof log.finalG === 'number' && Number.isFinite(log.finalG)) return `${Math.round(log.finalG)} г`
  const water = planValue(log, 'waterG', ' г')
  return water ? `план ${water}` : 'Вода не указана'
}

export const fmtDate = (ts: number) =>
  new Date(ts).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
