import { describe, expect, it } from 'vitest'
import { firstBrewPlan } from '../firstBrew'
import type { RepeatPlan } from './repeatPlan'
import { proposeV60PourExperiment } from './v60PourExperiment'

const starter = (): RepeatPlan => ({
  ...firstBrewPlan(),
  beanId: 'lot-1',
  beanRoastDate: '2026-12-01',
  grind: { grinder: { id: 'my-grinder', profileId: 'profile-1' }, setting: '23' },
})

describe('planned V60 pour segmentation', () => {
  it('splits the known starter into four positive water-target windows and preserves the final drain instruction', () => {
    const plan = starter()
    const original = JSON.stringify(plan)
    const result = proposeV60PourExperiment(plan, 'more')
    expect(result.kind).toBe('experiment')
    if (result.kind !== 'experiment') throw new Error(result.message)
    expect(result.before.positiveWaterSteps).toBe(3)
    expect(result.after.positiveWaterSteps).toBe(4)
    expect(result.before.totalDurationS).toBe(180)
    expect(result.after.totalDurationS).toBe(180)
    expect(result.after.windows.map(s => [s.startS, s.endS, s.fromG, s.toG])).toEqual([
      [0, 45, 0, 45], [45, 67, 45, 98], [67, 90, 98, 150], [90, 180, 150, 250],
    ])
    expect(result.plan.steps[0]).toEqual(plan.steps[0])
    expect(result.plan.steps.at(-1)).toEqual(plan.steps.at(-1))
    expect({ ...result.plan, steps: plan.steps }).toEqual(plan)
    expect(JSON.stringify(plan)).toBe(original)
  })

  it('merges the two starter post-first additions but retains the combined drain command', () => {
    const plan = starter()
    const result = proposeV60PourExperiment(plan, 'fewer')
    expect(result.kind).toBe('experiment')
    if (result.kind !== 'experiment') throw new Error(result.message)
    expect(result.before.positiveWaterSteps).toBe(3)
    expect(result.after.positiveWaterSteps).toBe(2)
    expect(result.after.windows.map(s => [s.startS, s.endS, s.fromG, s.toG])).toEqual([
      [0, 45, 0, 45], [45, 180, 45, 250],
    ])
    expect(result.plan.steps).toEqual([
      plan.steps[0],
      { duration: 135, pourTo: 250, note: plan.steps[2]!.note },
    ])
    expect({ ...result.plan, steps: plan.steps }).toEqual(plan)
  })

  it('keeps named holds and terminal drain windows unchanged, and never merges across a hold', () => {
    const plan = { ...starter(), steps: [
      { duration: 45, pourTo: 45, note: 'блюм' },
      { duration: 40, pourTo: 120, note: 'первое вливание' },
      { duration: 15, pourTo: 120, note: 'Пауза' },
      { duration: 40, pourTo: 250, note: 'долить' },
      { duration: 40, pourTo: 250, note: 'Дождаться окончания пролива' },
    ] }
    const result = proposeV60PourExperiment(plan, 'more')
    expect(result.kind).toBe('experiment')
    if (result.kind !== 'experiment') throw new Error(result.message)
    expect(result.after.windows.filter(s => s.fromG === s.toG)).toEqual(
      result.before.windows.filter(s => s.fromG === s.toG),
    )
    expect(result.plan.steps[2]).toEqual(plan.steps[2])
    expect(result.plan.steps.at(-1)).toEqual(plan.steps.at(-1))
    expect(proposeV60PourExperiment(plan, 'fewer')).toMatchObject({ kind: 'unavailable' })
  })

  it('does not split the first positive addition, even without a bloom label', () => {
    const plan = { ...starter(), steps: [{ duration: 180, pourTo: 250 }] }
    expect(proposeV60PourExperiment(plan, 'more')).toMatchObject({ kind: 'unavailable' })
    expect(proposeV60PourExperiment(plan, 'fewer')).toMatchObject({ kind: 'unavailable' })
  })

  it('does not use a sub-10 g or sub-10 s half as an automatic segment', () => {
    const plan = { ...starter(), waterG: 64, steps: [
      { duration: 45, pourTo: 45, note: 'блюм' },
      { duration: 20, pourTo: 64 },
    ] }
    expect(proposeV60PourExperiment(plan, 'more')).toMatchObject({ kind: 'unavailable' })
    expect(proposeV60PourExperiment({ ...plan, waterG: 65, steps: [plan.steps[0]!, { duration: 19, pourTo: 65 }] }, 'more')).toMatchObject({ kind: 'unavailable' })
    const boundary = proposeV60PourExperiment({ ...plan, waterG: 65, steps: [plan.steps[0]!, { duration: 20, pourTo: 65 }] }, 'more')
    expect(boundary.kind).toBe('experiment')
    if (boundary.kind === 'experiment') expect(boundary.plan.steps.slice(1).map(s => [s.duration, s.pourTo])).toEqual([[10, 55], [10, 65]])
  })

  it('preserves fractional endpoint grams, with an integer-gram midpoint and exact total seconds', () => {
    const plan = { ...starter(), waterG: 150.4, steps: [
      { duration: 45, pourTo: 45.1 },
      { duration: 41, pourTo: 150.4 },
    ] }
    const result = proposeV60PourExperiment(plan, 'more')
    expect(result.kind).toBe('experiment')
    if (result.kind !== 'experiment') throw new Error(result.message)
    expect(result.plan.steps.slice(1).map(s => [s.duration, s.pourTo])).toEqual([[20, 98], [21, 150.4]])
    expect(result.plan.waterG).toBe(150.4)
    expect(result.before.totalDurationS).toBe(result.after.totalDurationS)
  })

  it.each(['hario-switch', 'moccamaster', 'aero', 'french'])('does not touch method %s', method => {
    expect(proposeV60PourExperiment({ ...starter(), method }, 'more')).toMatchObject({ kind: 'unavailable', reason: 'unsupported-method' })
    expect(proposeV60PourExperiment({ ...starter(), method }, 'fewer')).toMatchObject({ kind: 'unavailable', reason: 'unsupported-method' })
  })

  it.each([
    [{ duration: 45, pourTo: 45 }, { duration: 45, pourTo: 250, valve: 'closed' as const }],
    [{ duration: 45, pourTo: 45 }, { duration: 45, pourTo: 200 }],
    [{ duration: 45, pourTo: 100 }, { duration: 45, pourTo: 50 }, { duration: 45, pourTo: 250 }],
    [{ duration: 45, pourTo: 45 }, { duration: NaN, pourTo: 250 }],
    [{ duration: 45, pourTo: 45 }, { duration: 45, pourTo: Infinity }],
    [{ duration: 45, pourTo: 45 }, { duration: 0, pourTo: 250 }],
    [{ duration: 45, pourTo: 45 }, { duration: 4.5, pourTo: 250 }],
    [],
  ])('refuses incomplete or invalid plan %j', (...steps) => {
    expect(proposeV60PourExperiment({ ...starter(), steps }, 'more')).toMatchObject({ kind: 'unavailable' })
  })

  it.each([
    'После вливания перемешать три раза',
    'Слить воду и начать снова',
    'Влить по стенке воронки, подождать 30 с',
  ])('keeps custom procedural instruction "%s" for manual editing', note => {
    const plan = starter()
    plan.steps[1] = { ...plan.steps[1]!, note }
    expect(proposeV60PourExperiment(plan, 'more')).toMatchObject({ kind: 'unavailable', reason: 'ambiguous-instructions' })
    expect(proposeV60PourExperiment(plan, 'fewer')).toMatchObject({ kind: 'unavailable', reason: 'ambiguous-instructions' })
  })

  it('does not split a final step whose exact note also instructs draining', () => {
    const plan = { ...starter(), steps: [starter().steps[0]!, starter().steps[2]!] }
    expect(proposeV60PourExperiment(plan, 'more')).toMatchObject({ kind: 'unavailable' })
  })

  it('does not make the final drain command occur before later water targets', () => {
    const plan = { ...starter(), steps: [
      starter().steps[0]!,
      { ...starter().steps[2]!, pourTo: 150 },
      { duration: 40, pourTo: 250 },
    ] }
    expect(proposeV60PourExperiment(plan, 'fewer')).toMatchObject({ kind: 'unavailable', reason: 'ambiguous-instructions' })
  })

  it('does not relabel an unrelated later ordinal after splitting earlier steps', () => {
    const plan = { ...starter(), steps: [
      { duration: 45, pourTo: 45, note: 'блюм' },
      { duration: 40, pourTo: 230, note: 'первое вливание' },
      { duration: 10, pourTo: 240, note: 'второе вливание' },
      { duration: 10, pourTo: 250 },
    ] }
    expect(proposeV60PourExperiment(plan, 'more')).toMatchObject({ kind: 'unavailable' })
  })

  it('does not mutate source recipe, identity, grinder, step objects or other fields', () => {
    const plan = {
      ...starter(), id: 'recipe-1', createdAt: 123, favorite: true,
      steps: starter().steps.map(s => Object.freeze(s)),
    }
    Object.freeze(plan.steps)
    Object.freeze(plan)
    const result = proposeV60PourExperiment(plan, 'more')
    expect(result.kind).toBe('experiment')
    if (result.kind !== 'experiment') throw new Error(result.message)
    expect({ ...result.plan, steps: plan.steps }).toEqual(plan)
    expect(result.plan.steps).not.toBe(plan.steps)
    expect(result.plan.steps[0]).not.toBe(plan.steps[0])
  })
})
