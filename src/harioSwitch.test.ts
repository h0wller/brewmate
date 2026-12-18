import { repeatPlanFromLog } from './brewlog/repeatPlan'
import { expect, test } from 'vitest'
import { starter } from './recipeStart'
import { toCoffeeJSON, parseCoffeeJSON } from './coffeejson/coffeejson'

test('Hario Switch retains separate immersion and drawdown steps', () => {
  const plan = starter('hario-switch')
  expect(plan).toMatchObject({ doseG: 12, waterG: 200 })
  expect(plan.steps.map(step => [step.duration, step.pourTo])).toEqual([[120, 200], [60, 200]])
  const recipe = { ...plan, id: 'switch', title: 'Switch', method: 'hario-switch', createdAt: 1 }
  expect(repeatPlanFromLog(recipe)?.steps).toMatchObject([{ valve: 'closed' }, { valve: 'open' }])
  const older = { ...recipe, steps: [{ duration: 120, pourTo: 200, note: 'Закрой клапан' }] }
  expect(repeatPlanFromLog(older)?.steps[0]).not.toHaveProperty('valve')
  const transfer = toCoffeeJSON([recipe])
  expect(JSON.parse(transfer).coffeejson).toBe('1.3')
  expect(transfer).toContain('hario-switch')
  expect(JSON.parse(transfer).recipes[0].steps[1]).toMatchObject({ kind: 'valve_open', at_s: 120 })
  expect(JSON.parse(transfer).recipes[0].steps[1]).not.toHaveProperty('to_water')
  expect(parseCoffeeJSON(transfer).recipes[0]).toMatchObject({ method: 'hario-switch', steps: plan.steps })
})

test('untimed Open/Close commands in the ONIBUS CoffeeJSON shape do not silently disappear', () => {
  // Timing and command shape from the public CoffeeJSON 1.3 ONIBUS Switch fixture.
  const source = {
    title: 'Untimed Switch fixture', method: 'immersion', brewer: { id: 'hario-switch' },
    coffee: { value: 13, unit: 'gram' }, water: { value: 215, unit: 'milliliter' },
    steps: [
      { kind: 'valve_close' },
      { kind: 'bloom', at_s: 0, to_water: { value: 50, unit: 'milliliter' } },
      { at_s: 60, to_water: { value: 215, unit: 'milliliter' } },
      { kind: 'valve_open' },
    ],
  }
  for (const steps of [source.steps, source.steps.slice(1)]) {
    const result = parseCoffeeJSON(JSON.stringify({ coffeejson: '1.3', recipes: [{ ...source, steps }] }))
    expect(result.recipes).toEqual([])
    expect(result.skipped).toEqual([{ title: source.title, reason: expect.stringContaining('Действия клапана Hario Switch нельзя перенести в таймер без потерь') }])
  }
})
