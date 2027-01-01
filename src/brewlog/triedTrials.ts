import { hasHiddenGrindFieldsInObject, sameGrinderProfile } from '../grinders/grind'
import type { BrewLog } from '../types'
import { waterSnapshot } from '../water/profiles'
import { sameSettingOnProfile, sourceKey, trialSource } from './cupDecision'
import { repeatPlanFromLog, type RepeatPlan } from './repeatPlan'
import { sanitizeBrewLogProvenance } from './provenance'
import { stableJson } from '../sync/merge'

// A normalized snapshot must not silently drop damaged recorded values or a mix.
export function knownWater(value: unknown) {
  const snapshot = waterSnapshot(value)
  if (!snapshot) return
  const raw = value as Record<string, unknown>
  const mass = snapshot.unit === 'mass'
  if (raw.unit !== undefined && raw.unit !== 'volume' && raw.unit !== 'mass') return
  if (mass ? snapshot.ghMgKg === undefined || snapshot.alkalinityMgKg === undefined
    : snapshot.gh === undefined || snapshot.alkalinity === undefined || snapshot.tds === undefined) return
  // Historical explicit volume markers are a known equivalent encoding.
  // Every other retained raw property, including nested mixing instructions,
  // must survive the projection before it can establish an exact match.
  const canonical = raw.unit === 'volume' ? {...raw, unit: undefined} : raw
  if (stableJson(canonical) !== stableJson(snapshot)) return
  return snapshot
}

export function validRoastDate(value: string | undefined) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(value + 'T00:00:00Z')
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0,10) === value
}

function completePlan(cup: BrewLog | RepeatPlan) {
  const plan = repeatPlanFromLog(cup as BrewLog)
  if (!plan || !['v60','hario-switch'].includes(plan.method) || !plan.beanId?.trim() ||
      !validRoastDate(plan.beanRoastDate) || plan.tempC <= 0 || plan.tempC > 100 ||
      !plan.grind?.setting || !sameGrinderProfile(plan.grind.grinder,plan.grind.grinder) ||
      hasHiddenGrindFieldsInObject(cup.grind) || !knownWater(cup.waterPlan) ||
      stableJson(cup.steps) !== stableJson(plan.steps) ||
      plan.steps.at(-1)?.pourTo !== plan.waterG ||
      (plan.method === 'hario-switch' && plan.steps.some(step => !step.valve))) return
  return plan
}

function sameLot(a: BrewLog, b: BrewLog) {
  return a.method === b.method && a.beanId === b.beanId && a.beanRoastDate === b.beanRoastDate
}

// The timer saves waterSnapshot from the explicit current water selection and
// waterPlan from the saved plan (BrewTimer.tsx). Neither has a separate v1
// provenance key; require complete raw records instead, not inferred chemistry.
// All tracked plan fields and completion/timestamp evidence require known v1
// provenance, not missing, estimated, incompatible or sanitized-away metadata.
export function knownProvenance(cup: BrewLog) {
  const provenance = cup.provenance
  if (provenance?.version !== 1 || !provenance.fields ||
      stableJson(sanitizeBrewLogProvenance(cup).provenance) !== stableJson(provenance)) return false
  const fields = ['method','doseG','waterG','tempC','grind','steps','beanId','beanRoastDate','durationS','startedAt'] as const
  for (const field of [...fields, ...(cup.waterTdsBand === undefined ? [] : ['waterTdsBand' as const])]) {
    const source = provenance.fields[field]
    if (!source || source.kind === 'estimated' ||
        (source.kind === 'recipe_snapshot' && source.recipeId !== cup.recipeId)) return false
  }
  return true
}

function validCup(cup: BrewLog) {
  return typeof cup.id === 'string' && !!cup.id && Number.isFinite(cup.createdAt) && Number.isFinite(cup.startedAt) &&
    Number.isFinite(cup.durationS) && cup.durationS > 0 && knownProvenance(cup) && !!completePlan(cup) && !!knownWater(cup.waterSnapshot) &&
    (cup.waterTrialTarget === undefined || !!knownWater(cup.waterTrialTarget))
}

/** Absent parent is distinct from invalid evidence. An orphan cannot become a root. */
function series(log: BrewLog, journal: BrewLog[], read: (key:string)=>string|null) {
  const index = new Map<string, BrewLog | undefined>()
  for (const row of journal) index.set(row.id, index.has(row.id) ? undefined : row)
  const parentOf = (row: BrewLog): BrewLog | null | undefined => {
    try {
      if (row.recipeId !== undefined && (typeof row.recipeId !== 'string' || !row.recipeId)) return undefined
      if (row.reference !== undefined && (!row.reference || !Number.isInteger(row.reference.sourceRating) || row.reference.sourceRating < 1 || row.reference.sourceRating > 5)) return undefined
      if (row.trial !== undefined && (!row.trial || !['grind','dose'].includes(row.trial.variable) || !['sour','bitter','weak','balanced'].includes(row.trial.baselineTaste))) return undefined
      const raw = row.recipeId ? read(sourceKey(row.recipeId)) : null
      const linked = raw === null ? undefined : trialSource(row, index, () => raw)
      if (raw !== null && !linked) return undefined
      // A legacy ID-only reference cannot establish identity after replacement.
      if (!linked && (row.trial !== undefined || row.reference !== undefined)) return undefined
      const ids = [linked?.id]
      for (const old of [row.trial, row.reference]) {
        if (old === undefined) continue
        if (!old || typeof old.sourceLogId !== 'string' || !old.sourceLogId) return undefined
        ids.push(old.sourceLogId)
      }
      const parents = new Set(ids.filter(id => id !== undefined))
      if (!parents.size) return null
      if (parents.size !== 1) return undefined
      const up = index.get([...parents][0]!)
      if (!up || up.id === row.id || !sameLot(up, row)) return undefined
      return up
    } catch { return undefined }
  }
  const rootOf = (row: BrewLog) => {
    const seen = new Set<string>()
    for (let current = row; !seen.has(current.id);) {
      if (!validCup(current)) return
      seen.add(current.id)
      const up = parentOf(current)
      if (up === null) return current.id
      if (!up) return
      current = up
    }
  }
  const self = index.get(log.id)
  if (!self || self.createdAt !== log.createdAt || !sameLot(self, log)) return []
  const root = rootOf(self)
  return root ? [...index.values()].filter((row): row is BrewLog => !!row && row.id !== log.id && rootOf(row) === root) : []
}

/** Exact recorded plan equality, not proof of actual grinder clicks or taste. */
function samePlan(next: RepeatPlan, cup: RepeatPlan) {
  return next.method === cup.method && next.beanId === cup.beanId &&
    next.beanRoastDate === cup.beanRoastDate && next.waterTdsBand === cup.waterTdsBand &&
    stableJson(next.waterPlan) === stableJson(cup.waterPlan) &&
    next.doseG === cup.doseG && next.waterG === cup.waterG && next.tempC === cup.tempC &&
    sameGrinderProfile(next.grind?.grinder, cup.grind?.grinder) &&
    !!next.grind?.setting && !!cup.grind?.setting && sameSettingOnProfile(next.grind.setting, cup.grind.setting, next.grind.grinder, cup.grind.grinder) &&
    next.grind.size === cup.grind.size && stableJson(next.steps) === stableJson(cup.steps)
}

/** Completed cups of this series with an exact known plan and actual water record. */
export function triedCups(next: RepeatPlan & Pick<BrewLog, 'waterTrialTarget'>, source: BrewLog, journal: BrewLog[], read=(key:string)=>localStorage.getItem(key)) {
  const candidate = completePlan(next)
  const actual = knownWater(source.waterSnapshot)
  const target = knownWater(next.waterTrialTarget)
  if (!candidate || !actual || !validCup(source) ||
      (next.waterTrialTarget !== undefined && !target)) return []
  return series(source, journal, read).filter(cup => {
    const plan = completePlan(cup)
    const water = knownWater(cup.waterSnapshot)
    return !!plan && !!water && stableJson(actual) === stableJson(water) && samePlan(candidate, plan) &&
      (target === undefined ? cup.waterTrialTarget === undefined :
        stableJson(target) === stableJson(knownWater(cup.waterTrialTarget)))
  }).sort((a, b) => b.startedAt - a.startedAt || a.id.localeCompare(b.id))
}

export const triedWitness = (cups: BrewLog[]) => stableJson(cups)
