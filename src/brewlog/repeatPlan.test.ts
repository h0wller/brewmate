import { describe, expect, it } from 'vitest'
import type { BrewLog } from '../types'
import { repeatPlanFromLog, repeatPlanWithDose } from './repeatPlan'

const log: BrewLog = {
  id: 'cup', recipeId: 'old-recipe', title: 'V60', method: 'v60',
  doseG: 15, waterG: 250, tempC: 92,
  grind: { grinder: { id: 'custom', label: 'Моя' }, size: 'medium', setting: '22 клика' },
  steps: [{ duration: 20, pourTo: 0, note: 'Промыть фильтр' }, { duration: 40, pourTo: 250, note: 'Влить' }],
  beanId: 'old-bean', beanRoastDate: '2026-11-24', waterTdsBand: 'low',
  startedAt: 1, createdAt: 2, updatedAt: 3, durationS: 180, finalG: 230,
  curve: [{ t: 180, g: 230 }], taste: 'balanced', rating: 4, notes: 'Not part of the plan',
  trial: { sourceLogId: 'test', variable: 'grind', baselineTaste: 'bitter' },
  reference: { sourceLogId: 'past', sourceRating: 5 },
  provenance: { version: 1 },
}

describe('repeatPlanFromLog', () => {
  it('copies only the saved plan without sharing steps or grinder objects', () => {
    const plan = repeatPlanFromLog(log)!
    expect(plan).toEqual({
      title: 'Повтор · V60', method: log.method, doseG: 15, waterG: 250, tempC: 92,
      grind: log.grind, steps: log.steps, beanId: log.beanId,
      beanRoastDate: log.beanRoastDate, waterTdsBand: log.waterTdsBand,
    })
    plan.steps[0].note = 'Changed'
    plan.grind!.grinder!.label = 'Changed'
    expect(log.steps[0].note).toBe('Промыть фильтр')
    expect(log.grind?.grinder?.label).toBe('Моя')
  })

  it('drops the stale starter dose from the new repeat name without editing the saved cup', () => {
    const source = { ...log, title: 'Проба · Стартовый V60 · 15 г', doseG: 15.8 }
    expect(repeatPlanFromLog(source)).toMatchObject({ title: 'Повтор · Проба · Стартовый V60', doseG: 15.8 })
    expect(source.title).toBe('Проба · Стартовый V60 · 15 г')
  })

  it('removes a stale generated starter suffix after explicitly choosing the actual dose',()=>{
    const planned=repeatPlanFromLog({...log,title:'Стартовый V60 · 15 г'})!
    expect(repeatPlanWithDose(planned,14)).toMatchObject({title:'Повтор · Стартовый V60',doseG:14})
    expect(repeatPlanWithDose(planned,15)).toMatchObject({title:'Повтор · Стартовый V60 · 15 г',doseG:15})
    expect(repeatPlanWithDose({...planned,title:'Моя чашка · 15 г'},14).title).toBe('Моя чашка · 15 г')
    expect(planned.doseG).toBe(15)
  })
  it('preserves custom names and an unchanged starter name', () => {
    const custom = 'Кения · Стартовый V60 · 15 г'
    expect(repeatPlanFromLog({ ...log, title: custom, doseG: 15.8 })?.title).toBe('Повтор · ' + custom)
    expect(repeatPlanFromLog({ ...log, title: 'Стартовый V60 · 15 г' })?.title).toBe('Повтор · Стартовый V60 · 15 г')
  })

  it('allows missing context and does not assume steps must use all the recipe water', () => {
    const plan = repeatPlanFromLog({
      ...log, recipeId: undefined, beanId: undefined, beanRoastDate: undefined,
      grind: undefined, waterTdsBand: undefined,
      steps: [{ duration: 30, pourTo: 40 }],
    })
    expect(plan).toMatchObject({ waterG: 250, steps: [{ duration: 30, pourTo: 40 }] })
    expect(plan?.beanId).toBeUndefined()
    expect(plan?.beanRoastDate).toBeUndefined()
    expect(plan?.waterTdsBand).toBeUndefined()
    expect(plan?.grind).toBeUndefined()
  })

  it.each([
    { method: '' }, { doseG: 0 }, { waterG: Infinity }, { tempC: NaN },
    { steps: [] }, { steps: null }, { steps: [null] },
    { steps: [{ duration: '30', pourTo: 40 }] },
    { steps: [{ duration: 0, pourTo: 40 }] },
    { steps: [{ duration: 30, pourTo: -1 }] },
    { steps: [{ duration: 30, pourTo: 251 }] },
    { steps: [{ duration: 30, pourTo: 200 }, { duration: 30, pourTo: 150 }] },
    { steps: [{ duration: 30, pourTo: 40, note: {} }] },
    { steps: [{ duration: Number.MAX_VALUE, pourTo: 0 }, { duration: Number.MAX_VALUE, pourTo: 250 }] },
  ])('rejects a damaged timer plan (%j)', patch => {
    expect(repeatPlanFromLog({ ...log, ...patch } as BrewLog)).toBeUndefined()
  })
})

it('keeps Moccamaster water in the plan without inventing a cup measurement', () => {
  const waterPlan = { name: 'Фильтр дома' }
  const plan = repeatPlanFromLog({ ...log, method: 'moccamaster', waterPlan })
  expect(plan?.waterPlan).toEqual(waterPlan)
  expect(plan).not.toHaveProperty('waterSnapshot')
})
