import type { BrewLog } from '../types'
import { logForStorage } from './grindSource'
import { readSnapshotGrind, sameGrinderProfile } from '../grinders/grind'
import { waterSnapshot } from '../water/profiles'
import { readDecision, sameSettingOnProfile, trialSource, type Decision } from './cupDecision'
import { repeatPlanFromLog } from './repeatPlan'
import { sameWaterRecord } from './waterTrial'

type Field = 'doseG' | 'tempC' | 'grind'
type Cup = { log: BrewLog; decision: Decision }
type Group = { value: string; cups: Cup[]; repeats: number }
export interface CupSeries {
  root: BrewLog
  field?: Field
  groups: Group[]
  excluded: { log: BrewLog; reason: string }[]
  candidate?: BrewLog
  choices?: { value: string; log: BrewLog }[]
  mixedVotes?: boolean
}

// Follow explicit recipe links (including repeats) and older trial metadata.
// Coincidentally matching recipes, bean names and ratings are never links.
export function linkedSeries(history: BrewLog[], read?: (key: string) => string | null) {
  const unique = new Map<string, BrewLog | undefined>()
  for (const cup of history) unique.set(cup.id, unique.has(cup.id) ? undefined : cup)
  const hasParent = new Set<BrewLog>()
  const children = new Map<BrewLog, BrewLog[]>()
  for (const cup of history) {
    if (!cup.id || !unique.get(cup.id)) continue
    const linked = trialSource(cup, unique, read)
    const source = linked ?? (cup.trial && unique.get(cup.trial.sourceLogId))
    if (!source || !unique.get(source.id) || (cup.trial && cup.trial.sourceLogId !== source.id)) continue
    hasParent.add(cup)
    const next = children.get(source) ?? []
    next.push(cup)
    children.set(source, next)
  }
  // Each member has at most one parent. Cycles have no root and are ignored.
  const byCup = new Map<BrewLog, { root: BrewLog; cups: BrewLog[]; differentLot: Set<BrewLog> }>()
  for (const root of children.keys()) {
    if (root.method !== 'v60' || hasParent.has(root)) continue
    const cups = [root]
    const family = { root, cups, differentLot: new Set<BrewLog>() }
    for (const cup of cups) {
      byCup.set(cup, family)
      for (const child of children.get(cup) ?? []) {
        if (family.differentLot.has(cup) || child.beanId !== root.beanId || child.beanRoastDate !== root.beanRoastDate) {
          family.differentLot.add(child)
        }
        cups.push(child)
      }
    }
  }
  return byCup
}

function missing(log: BrewLog, view: 'journal' | 'report') {
  if (log.method !== 'v60') return 'Другой способ заваривания'
  if (log.grind && !readSnapshotGrind(logForStorage(log).grind)) return 'Проверьте запись помола'
  const plan = repeatPlanFromLog(log)
  if (!plan) return 'Неполный план заваривания'
  if (!plan.beanId?.trim() || !plan.beanRoastDate?.trim()) return 'Не указано зерно или дата обжарки'
  if (plan.tempC <= 0 || plan.tempC > 100) return 'Проверьте температуру'
  if (!log.grind?.setting || !plan.grind?.setting || !sameGrinderProfile(plan.grind.grinder, plan.grind.grinder)) {
    return 'Нужны профиль кофемолки и настройка'
  }
  const water = waterSnapshot(log.waterSnapshot)
  if (!water) return 'Не указана вода'
  const absent = []
  if (water.gh === undefined) absent.push('GH')
  if (water.alkalinity === undefined) absent.push('щёлочность')
  if (water.tds === undefined) absent.push('TDS')
  if (absent.length) {
    if (view === 'report') return 'Не хватает GH, щёлочности или TDS воды'
    if (water.unit === 'mass') return 'Профиль в мг/кг не подходит для сравнения в мг/л'
    if (absent.length === 1) return absent[0] === 'щёлочность' ? 'Не указана щёлочность воды' : 'Не указан ' + absent[0] + ' воды'
    return 'Не указаны ' + absent.slice(0, -1).join(', ') + ' и ' + absent.at(-1) + ' воды'
  }
  if (log.waterTrialTarget && !sameWaterRecord(log.waterTrialTarget, water)) return 'Вода не совпала с целью пробы'
}

const differences: Record<Field, string> = {
  doseG: 'Изменилась доза', tempC: 'Изменилась температура', grind: 'Изменился помол',
}

function compare(root: BrewLog, log: BrewLog): Field[] | string {
  if (!sameWaterRecord(root.waterSnapshot, log.waterSnapshot) || root.waterTdsBand !== log.waterTdsBand) {
    return 'Разные записи воды'
  }
  if (!sameGrinderProfile(root.grind?.grinder, log.grind?.grinder)) return 'Другой профиль кофемолки'
  if (root.waterG !== log.waterG) return 'Изменилась масса воды'
  if (JSON.stringify(repeatPlanFromLog(root)?.steps) !== JSON.stringify(repeatPlanFromLog(log)?.steps)) {
    return 'Изменились шаги рецепта'
  }
  if (root.grind?.size !== log.grind?.size) return 'Изменилась крупность помола'
  const changes: Field[] = []
  if (root.doseG !== log.doseG) changes.push('doseG')
  if (root.tempC !== log.tempC) changes.push('tempC')
  if (!sameSettingOnProfile(root.grind!.setting!, log.grind!.setting!, root.grind?.grinder, log.grind?.grinder)) changes.push('grind')
  return changes
}

function label(log: BrewLog, field?: Field) {
  if (!field) return 'Исходный план'
  if (field === 'grind') return log.grind!.setting!
  return String(log[field]).replace('.', ',') + (field === 'doseG' ? ' г' : ' °C')
}

export function selectSeries(log: BrewLog, history: BrewLog[], read?: (key: string) => string | null, view: 'journal' | 'report' = 'journal'): CupSeries | undefined {
  const current = history.find(cup => cup.id === log.id && cup.createdAt === log.createdAt)
  const family = current && linkedSeries(history, read).get(current)
  if (!family) return
  const { root, differentLot } = family
  const cups = family.cups.sort((a, b) => a.startedAt - b.startedAt || a.createdAt - b.createdAt || a.id.localeCompare(b.id))
  const baselineIssue = missing(root, view)
  const excluded: CupSeries['excluded'] = []
  const included: Cup[] = []
  let field: Field | undefined
  for (const item of cups) {
    const decision = readDecision(item, read)
    const issue = item !== root && baselineIssue ? 'Исходная чашка: ' + baselineIssue : missing(item, view)
    const delta = issue ?? (differentLot.has(item) ? 'Другая пачка в цепочке проб' : compare(root, item))
    const extra = field && typeof delta !== 'string' && delta.find(key => key !== field)
    let reason: string
    if (typeof delta === 'string') reason = delta
    else if (extra) reason = differences[extra]
    else if (delta.length > 1) reason = 'Изменилось несколько параметров'
    else if (!decision) reason = 'Нет вердикта'
    else {
      // The first eligible one-variable change fixes the axis, independent of preferences.
      field ??= delta[0]
      included.push({ log: item, decision })
      continue
    }
    excluded.push({ log: item, reason })
  }

  const groups: Group[] = []
  for (const cup of included) {
    const value = label(cup.log, field)
    let group = groups.find(g => field === 'grind' ? sameSettingOnProfile(g.value, value, g.cups[0].log.grind?.grinder, cup.log.grind?.grinder) : g.value === value)
    if (!group) {
      group = { value, cups: [], repeats: 0 }
      groups.push(group)
    }
    group.cups.push(cup)
    if (cup.decision === 'Повторить') group.repeats++
  }
  const max = Math.max(0, ...groups.map(g => g.repeats))
  const leaders = groups.filter(g => g.repeats === max)
  const series: CupSeries = { root, field, groups, excluded }
  if (!max || leaders.length !== 1) return series

  const leader = leaders[0]
  // More repeat votes can simply reflect more attempts. A higher share
  // elsewhere rules out a suggestion, but never wins on its own.
  const conflict = groups.some(group =>
    group.repeats * leader.cups.length > leader.repeats * group.cups.length)
  const latestRepeat = (group: Group) => group.cups.findLast(cup => cup.decision === 'Повторить')?.log
  const mixed = leader.cups.filter(cup => cup.decision === 'Не повторять').length >= leader.repeats
  if (conflict || mixed) {
    if (mixed) series.mixedVotes = true
    series.choices = groups.flatMap(group => {
      const log = latestRepeat(group)
      return log ? [{ value: group.value, log }] : []
    })
  } else {
    series.candidate = latestRepeat(leader)
  }
  return series
}
