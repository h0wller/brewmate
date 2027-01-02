import type { BrewLog, BrewStep, Recipe } from '../types'
import { supportsWaterPlan, waterSnapshot } from '../water/profiles'
import { isWaterTdsBand } from '../water/tds'
import { readSnapshotGrind } from '../grinders/grind'

export type RepeatPlan = Pick<Recipe,
  'title' | 'method' | 'doseG' | 'waterG' | 'tempC' | 'grind' | 'steps' | 'beanId' | 'beanRoastDate' | 'waterTdsBand' | 'waterPlan'>

export function hasReadableSteps(steps: unknown): steps is BrewStep[] {
  if (!Array.isArray(steps)) return false
  for (const step of steps as unknown[]) {
    if (!step || typeof step !== 'object' ||
      !('duration' in step) || !Number.isFinite(step.duration) ||
      !('pourTo' in step) || !Number.isFinite(step.pourTo) ||
      ('note' in step && step.note !== undefined && typeof step.note !== 'string') ||
      ('valve' in step && step.valve !== undefined && step.valve !== 'open' && step.valve !== 'closed')) return false
  }
  return true
}

function starterTitleForDose(title:string,method:string,doseG:number) {
  return method === 'v60' && doseG !== 15 &&
    /^(?:(?:Проба|Повтор|Повтор для проверки) · )*Стартовый V60 · 15 г$/u.test(title)
    ? title.slice(0, -' · 15 г'.length)
    : title
}

export function repeatPlanWithDose(plan:RepeatPlan,doseG:number):RepeatPlan {
  return {...plan,doseG,title:starterTitleForDose(plan.title,plan.method,doseG)}
}

export function repeatPlanFromLog(log: BrewLog | Recipe): RepeatPlan | undefined {
  const { title, method, doseG, waterG, tempC, steps, grind, beanId, beanRoastDate, waterTdsBand } = log
  const snapshotGrind = readSnapshotGrind(grind)
  if (typeof title !== 'string' || !title.trim() || typeof method !== 'string' || !method.trim() ||
    !Number.isFinite(doseG) || doseG <= 0 || !Number.isFinite(waterG) || waterG <= 0 ||
    !Number.isFinite(tempC) || tempC < 0 ||
    (beanId !== undefined && typeof beanId !== 'string') ||
    (beanRoastDate !== undefined && typeof beanRoastDate !== 'string') ||
    (waterTdsBand !== undefined && !isWaterTdsBand(waterTdsBand)) ||
    (grind !== undefined && !snapshotGrind) ||
    !hasReadableSteps(steps) || !steps.length) return undefined

  let total = 0
  let previousPour = 0
  for (const { duration, pourTo } of steps) {
    total += duration
    if (duration <= 0 || !Number.isFinite(total) || pourTo < previousPour || pourTo > waterG) return undefined
    previousPour = pourTo
  }

  // The starter template put its original dose in the name. A later trial
  // can change the plan without changing that name; do not rewrite custom names.
  const sourceTitle = starterTitleForDose(title,method,doseG)
  return {
    title: `Повтор · ${sourceTitle}`, method, doseG, waterG, tempC, beanId, beanRoastDate, waterTdsBand,
    waterPlan: supportsWaterPlan(method) ? waterSnapshot(log.waterPlan) : undefined,
    grind: snapshotGrind,
    steps: steps.map(({ duration, pourTo, note, valve }) => ({ duration, pourTo, note, ...(valve ? { valve } : {}) })),
  }
}

// Empty numeric recipe fields are persisted as zero. They are not measurements.
export function planValue(plan: Pick<RepeatPlan, 'method' | 'doseG' | 'waterG' | 'tempC'>,
  field: 'doseG' | 'waterG' | 'tempC', suffix: string) {
  const value = plan[field]
  if (!Number.isFinite(value) || ((plan.method === 'v60' || plan.method === 'hario-switch') && value <= 0)) return undefined
  return value + suffix
}
