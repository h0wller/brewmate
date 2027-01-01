import type { BrewLog } from '../types'
import { waterSnapshot } from '../water/profiles'
import { repeatPlanFromLog } from './repeatPlan'

// Equality of the recorded labels and known values, not of chemical composition.
export function sameWaterRecord(a: unknown, b: unknown) {
  return JSON.stringify(waterSnapshot(a)) === JSON.stringify(waterSnapshot(b))
}

// Explanatory only: volume profiles with known GH/alkalinity but no TDS.
// Mass-based profiles use a different contract; do not request fictitious TDS.
export function missingRecordedVolumeTds(value:unknown):boolean {
  const snapshot=waterSnapshot(value)
  if(!snapshot||snapshot.unit==='mass'||snapshot.gh===undefined||snapshot.alkalinity===undefined||snapshot.tds!==undefined)return false
  const raw=value as Record<string,unknown>
  return (raw.unit===undefined||raw.unit==='volume')&&raw.tds===undefined
}

export const waterTrialMessage = {
  missing: 'Не подтверждено: вода указана не для обеих чашек.',
  mismatch: 'В пробе записана не та вода, что была выбрана для плана.',
  'same-record': 'В обеих чашках одна и та же запись о воде. Изменение не подтверждено.',
  'other-plan': 'Отличается не только запись о воде или не удаётся сверить остальные настройки.',
  'different-records': 'Записаны разные профили воды. Остальные сохранённые настройки плана совпадают.',
} as const

export function assessWaterTrial(left: BrewLog, right: BrewLog): keyof typeof waterTrialMessage | undefined {
  const target = waterSnapshot(right.waterTrialTarget)
  if (left.method !== 'v60' || right.method !== 'v60' || !target) return
  const a = waterSnapshot(left.waterSnapshot)
  const b = waterSnapshot(right.waterSnapshot)
  if (!a || !b) return 'missing'
  if (!sameWaterRecord(target, b)) return 'mismatch'
  if (sameWaterRecord(a, b)) return 'same-record'
  const first = repeatPlanFromLog(left)
  const second = repeatPlanFromLog(right)
  if (!first || !second || JSON.stringify(first) !== JSON.stringify({ ...second, title: first.title, waterPlan: first.waterPlan })) return 'other-plan'
  return 'different-records'
}
