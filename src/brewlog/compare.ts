import type { BrewLog } from '../types'
import { METHODS } from '../beans/engine'
import type { MethodKey } from '../beans/engine'
import { formatGrind, grinderLabel } from '../grinders/grind'
import { isWaterTdsBand, WATER_TDS_BAND_LABEL } from '../water/tds'
import { hasCalculatedBrewLogFinalG, hasUserReportedBrewLogField } from './provenance'
import { isBrewTaste, TASTE_LABEL } from './taste'

const value = (n: number | undefined, unit: string) =>
  typeof n === 'number' && Number.isFinite(n) ? `${n} ${unit}` : undefined

function timer(log: BrewLog) {
  const source = log.provenance?.version === 1 ? log.provenance.fields?.durationS : undefined
  return source?.kind === 'timer' && source.clock === 'app_wall_clock' &&
    Number.isFinite(source.capturedAtMs) && source.capturedAtMs >= 0 && log.durationS >= 0
    ? value(log.durationS, 'с') : undefined
}

const fields: [string, (log: BrewLog) => string | undefined][] = [
  ['Метод', l => Object.hasOwn(METHODS, l.method) ? METHODS[l.method as MethodKey].label : l.method || undefined],
  ['Зерно', l => l.beanName || l.beanId],
  ['Дата обжарки', l => l.beanRoastDate],
  ['Кофемолка', l => grinderLabel(l.grind)],
  ['Помол по плану', l => formatGrind(l.grind) || undefined],
  ['Категория TDS воды (выбор)', l => isWaterTdsBand(l.waterTdsBand) ? WATER_TDS_BAND_LABEL[l.waterTdsBand] : undefined],
  ['Доза по плану', l => value(l.doseG, 'г')],
  ['Вода по плану', l => value(l.waterG, 'г')],
  ['Температура по плану', l => value(l.tempC, '°C')],
  ['Длительность по таймеру', timer],
  ['Последняя точка кривой (не масса напитка)', l => hasCalculatedBrewLogFinalG(l) ? value(l.finalG, 'г') : undefined],
  ['Отметка вкуса', l => hasUserReportedBrewLogField(l, 'taste') && isBrewTaste(l.taste) ? TASTE_LABEL[l.taste] : undefined],
  ['Оценка чашки', l => hasUserReportedBrewLogField(l, 'rating') && l.rating !== undefined ? `${l.rating} / 5` : undefined],
]

export function compareCups(left: BrewLog, right: BrewLog) {
  const context: string[] = []
  if (!left.method || !right.method) context.push('метод не указан')
  else if (left.method !== right.method) context.push('разные методы')
  if (!left.beanId || !right.beanId) context.push('зерно известно не для обеих чашек')
  else if (left.beanId !== right.beanId) context.push('разные записи о зерне')
  else if (left.beanRoastDate && right.beanRoastDate && left.beanRoastDate !== right.beanRoastDate) context.push('разные даты обжарки')
  const a = left.grind?.grinder?.id
  const b = right.grind?.grinder?.id
  if (!a || !b || a === 'custom' || b === 'custom') context.push('нет подтверждения, что кофемолка одна и та же')
  else if (a !== b) context.push('разные кофемолки')
  const rows = fields.map(([label, read]) => {
    const first = read(left)
    const second = read(right)
    return { label, first, second, differs: first !== undefined && second !== undefined && first !== second }
  })
  // Put known differences first, but never count missing values as equal or different.
  return { context, rows: [...rows.filter(row => row.differs), ...rows.filter(row => !row.differs)] }
}
