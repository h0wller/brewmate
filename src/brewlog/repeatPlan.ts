import type { BrewLog, BrewStep, Recipe } from '../types'
import { isWaterTdsBand } from '../water/tds'

export type RepeatPlan = Pick<Recipe,
  'title' | 'method' | 'doseG' | 'waterG' | 'tempC' | 'grind' | 'steps' | 'beanId' | 'beanRoastDate' | 'waterTdsBand'>

export function hasReadableSteps(steps: unknown): steps is BrewStep[] {
  if (!Array.isArray(steps)) return false
  for (const step of steps as unknown[]) {
    if (!step || typeof step !== 'object' ||
      !('duration' in step) || !Number.isFinite(step.duration) ||
      !('pourTo' in step) || !Number.isFinite(step.pourTo) ||
      ('note' in step && step.note !== undefined && typeof step.note !== 'string')) return false
  }
  return true
}

export function repeatPlanFromLog(log: BrewLog): RepeatPlan | undefined {
  const { title, method, doseG, waterG, tempC, steps, grind, beanId, beanRoastDate, waterTdsBand } = log
  if (typeof title !== 'string' || !title.trim() || typeof method !== 'string' || !method.trim() ||
    !Number.isFinite(doseG) || doseG <= 0 || !Number.isFinite(waterG) || waterG <= 0 ||
    !Number.isFinite(tempC) || tempC < 0 ||
    (beanId !== undefined && typeof beanId !== 'string') ||
    (beanRoastDate !== undefined && typeof beanRoastDate !== 'string') ||
    (waterTdsBand !== undefined && !isWaterTdsBand(waterTdsBand)) ||
    !hasReadableSteps(steps) || !steps.length) return undefined

  let total = 0
  let previousPour = 0
  for (const { duration, pourTo } of steps) {
    total += duration
    if (duration <= 0 || !Number.isFinite(total) || pourTo < previousPour || pourTo > waterG) return undefined
    previousPour = pourTo
  }

  return {
    title: `Повтор · ${title}`, method, doseG, waterG, tempC, beanId, beanRoastDate, waterTdsBand,
    grind: grind ? {
      size: grind.size, setting: grind.setting,
      grinder: grind.grinder ? { id: grind.grinder.id, label: grind.grinder.label } : undefined,
    } : undefined,
    steps: steps.map(({ duration, pourTo, note }) => ({ duration, pourTo, note })),
  }
}
