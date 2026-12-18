import type { BrewLog } from '../types'
import { METHODS } from '../beans/engine'
import type { MethodKey } from '../beans/engine'
import { formatGrind, grinderLabel, sameGrinderProfile } from '../grinders/grind'
import { isWaterTdsBand, WATER_TDS_BAND_LABEL } from '../water/tds'
import { hasCalculatedBrewLogFinalG, hasUserReportedBrewLogField } from './provenance'
import { isBrewTaste, TASTE_LABEL } from './taste'
import { planValue, hasReadableSteps } from './repeatPlan'
import { stepStats } from './curve'

const value = (n: number | undefined, unit: string) =>
  typeof n === 'number' && Number.isFinite(n) ? `${n} ${unit}` : undefined

function timer(log: BrewLog) {
  const source = log.provenance?.version === 1 ? log.provenance.fields?.durationS : undefined
  return source?.kind === 'timer' && source.clock === 'app_wall_clock' &&
    Number.isFinite(source.capturedAtMs) && source.capturedAtMs >= 0 && log.durationS >= 0
    ? value(log.durationS, 'с') : undefined
}

function plannedSteps({ steps, waterG, method }: BrewLog): string | undefined {
  if (!hasReadableSteps(steps) || steps.length === 0) return undefined
  const knownWater = Number.isFinite(waterG) && waterG > 0 ? waterG : undefined
  let previousTarget = 0
  let totalDuration = 0
  const labels: string[] = []
  for (const { duration, pourTo, valve } of steps) {
    totalDuration += duration
    if (duration <= 0 || !Number.isFinite(totalDuration) || pourTo < previousTarget ||
      (knownWater !== undefined && pourTo > knownWater)) return undefined
    const setting = valve === 'open' ? 'открыт' : valve === 'closed' ? 'закрыт' : 'не указан'
    const suffix = method === 'hario-switch' ? ` / клапан ${setting}` : ''
    labels.push(`${labels.length + 1}: ${duration} с / ${pourTo} г${suffix}`)
    previousTarget = pourTo
  }
  return labels.join('; ')
}

// A trace estimates the change in scale weight, not the mass of the beverage.
function traceSteps({ curve, steps }: BrewLog) {
  if (!Array.isArray(curve) || curve.length < 2 || curve.some((point, index) =>
    !point || !Number.isFinite(point.t) || !Number.isFinite(point.g) ||
    point.t < 0 || (index > 0 && point.t <= curve[index - 1].t))) return []
  const boundaryCovered = (time: number, stepDuration: number) => {
    const next = curve.findIndex(({ t }) => t >= time)
    return next >= 0 && (curve[next].t === time ||
      (next > 0 && curve[next].t - curve[next - 1].t <= stepDuration))
  }
  return stepStats(curve, steps).map(({ start, end, actualG }) => {
    // Do not infer a step from a trace that skips the step itself.
    const localPoints = curve.filter(({ t }) => t >= start && t <= end)
    if (localPoints.length < 2 || actualG === null || !Number.isFinite(actualG)) return undefined
    // A boundary crossed during a gap longer than the step has no useful estimate.
    if (!boundaryCovered(start, end - start) || !boundaryCovered(end, end - start)) return undefined
    return `${Number(actualG.toFixed(1))} г`
  })
}

const keySettings = {
  dose: 'Доза по плану',
  water: 'Вода по плану',
  temperature: 'Температура по плану',
  grind: 'Помол по плану',
} as const
const keySettingLabels = new Set<string>(Object.values(keySettings))

const fields: [string, (log: BrewLog) => string | undefined][] = [
  ['Метод', l => Object.hasOwn(METHODS, l.method) ? METHODS[l.method as MethodKey].label : l.method || undefined],
  ['Зерно', l => l.beanName || l.beanId],
  ['Дата обжарки', l => l.beanRoastDate],
  ['Кофемолка', l => grinderLabel(l.grind)],
  [keySettings.grind, l => formatGrind(l.grind) || undefined],
  ['Категория TDS воды (выбор)', l => isWaterTdsBand(l.waterTdsBand) ? WATER_TDS_BAND_LABEL[l.waterTdsBand] : undefined],
  [keySettings.dose, l => planValue(l, 'doseG', ' г')],
  [keySettings.water, l => planValue(l, 'waterG', ' г')],
  [keySettings.temperature, l => planValue(l, 'tempC', ' °C')],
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
  const comparableGrind = left.method === 'v60' || right.method === 'v60'
    ? sameGrinderProfile(left.grind?.grinder, right.grind?.grinder)
    : Boolean(a && a === b && a !== 'custom')
  if (!a || !b || a === 'custom' || b === 'custom') context.push('нет подтверждения, что кофемолка одна и та же')
  else if (a !== b) context.push('разные кофемолки')
  else if (!comparableGrind) context.push('нет подтверждения, что профиль кофемолки один и тот же')
  const rows = fields.map(([label, read]) => {
    const first = read(left)
    const second = read(right)
    return { label, first, second, differs: first !== undefined && second !== undefined && first !== second }
  })
  const firstSteps = plannedSteps(left)
  const secondSteps = plannedSteps(right)
  if (firstSteps !== undefined || secondSteps !== undefined) {
    rows.push({
      label: 'Шаги по плану (длительность / вода накопительно)',
      first: firstSteps, second: secondSteps,
      differs: firstSteps !== undefined && secondSteps !== undefined && firstSteps !== secondSteps,
    })
  }
  // Compare trace estimates over the same time windows, even when the targets were changed on purpose.
  const comparableWindows = firstSteps !== undefined && secondSteps !== undefined &&
    left.steps.length === right.steps.length && left.steps.every(({ duration }, i) => duration === right.steps[i].duration)
  if (left.method === 'v60' && right.method === 'v60' && comparableWindows) {
    const firstTrace = traceSteps(left)
    const secondTrace = traceSteps(right)
    if (firstTrace.some(x => x !== undefined) || secondTrace.some(x => x !== undefined)) {
      if (firstSteps !== secondSteps) context.push('цели пролива различаются; данные весов сопоставлены по одинаковым интервалам')
      for (let i = 0; i < left.steps.length; i++) {
        const first = firstTrace[i]
        const second = secondTrace[i]
        rows.push({
          label: `Шаг ${i + 1}: прирост веса по кривой (оценка)`,
          first: first ?? 'Нет замера', second: second ?? 'Нет замера',
          differs: first !== undefined && second !== undefined && first !== second,
        })
      }
    }
  }
  // Put known differences first, but never count missing values as equal or different.
  const differences = rows.filter(row => row.differs)
  return {
    context,
    // Keep recorded settings in the table; a dial change isn't comparable across models.
    keyChanges: differences.filter(row => keySettingLabels.has(row.label) &&
      (row.label !== keySettings.grind || comparableGrind)),
    rows: [...differences, ...rows.filter(row => !row.differs)],
  }
}
