import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { BrewTimer } from './BrewTimer'
import { switchActionNote } from './switchActionNote'
import { starter } from './recipeStart'
import { methodSteps } from './beans/engine'
import type { Recipe } from './types'

const state = vi.hoisted(() => ({ canControl: true, stepIndex: 0, status: 'run', liveG: 18, flow: 2, elapsed: 10, total: 300, liveStatus: { fresh: false, g: null, rate: null }, liveTrace: { segments: [], open: false, lastReceipt: null, count: 0, trimmed: false } }))
vi.mock('./useBrewTimer', () => ({ useBrewTimer: () => state, fmt: String }))
vi.mock('./ScaleChip', () => ({ ScaleChip: () => null }))

function render(recipe: Recipe, stepIndex: number, status = 'run') {
  Object.assign(state, { stepIndex, status })
  return renderToStaticMarkup(<BrewTimer recipe={recipe} />)
}
function timed(html: string) {
  expect(html).toContain('aria-label="Время заваривания"')
  expect(html).not.toMatch(/долить до|Вес на шаге|скорость|class="done"/)
}
function pour(html: string, target: number) {
  expect(html).toContain('aria-label="Вес на шаге"')
  expect(html).toContain('долить до ' + target + ' г')
  expect(html).toContain('скорость')
}
const base = { id: 'test', createdAt: 1, title: 'Утро' }

describe('live timer cues with synthetic scale readings', () => {
  it('distinguishes pouring, steeping and pressing even with identical notes', () => {
    const recipe = { ...base, method: 'french', ...starter('french') }
    recipe.steps = recipe.steps.map(step => ({ ...step, note: 'Текст бариста' }))
    pour(render(recipe, 0), 225)
    timed(render(recipe, 1))
    timed(render(recipe, 2, 'pause'))
  })
  it('splits tank fill and cycle, with no weight progress on either', () => {
    const recipe = { ...base, method: 'moccamaster', ...starter('moccamaster') }
    const before = JSON.stringify(recipe)
    timed(render(recipe, 0))
    const fill = render(recipe, 1)
    timed(fill)
    expect(fill).toContain('В резервуар · 501 г воды')
    const cycle = render(recipe, 2)
    timed(cycle)
    expect(cycle).not.toContain('В резервуар ·')
    expect(JSON.stringify(recipe)).toBe(before)
  })
  it('counts manual prewet once and respects older unsplit recipes', () => {
    const recipe = { ...base, ...starter('moccamaster'), method: 'moccamaster',
      steps: methodSteps('moccamaster', 30, 501, { bloom: 35, moccamasterMode: 'manual-prewet' }) }
    pour(render(recipe, 1), 75)
    expect(render(recipe, 2)).toContain('В резервуар · 426 г воды')
    timed(render(recipe, 2))
    timed(render(recipe, 3))
    const legacy = { ...recipe, steps: recipe.steps.slice(0, 3) }
    const original = JSON.stringify(legacy)
    timed(render(legacy, 2))
    expect(JSON.stringify(legacy)).toBe(original)
  })
  it('does not turn edited immersion or tank targets into manual pours', () => {
    const press = { ...base, ...starter('french'), method: 'french' }
    press.steps[0].pourTo = 200
    pour(render(press, 0), 200)
    timed(render(press, 1))
    timed(render(press, 2))
    const brewer = { ...base, ...starter('moccamaster'), method: 'moccamaster', waterG: 550 }
    const fill = render(brewer, 1)
    timed(fill)
    expect(fill).toContain('В резервуар · 550 г воды')
    timed(render(brewer, 2))
  })
  it('uses time only when edited machine targets no longer identify the stages', () => {
    for (const method of ['moccamaster', 'drip'] as const) {
      const recipe = { ...base, ...starter(method), method }
      recipe.steps[1].pourTo = recipe.waterG - 51
      const before = JSON.stringify(recipe)
      for (const index of [1, 2]) {
        const html = render(recipe, index)
        timed(html)
        expect(html).not.toContain('В резервуар ·')
        expect(html).toContain('Только таймер')
      }
      expect(JSON.stringify(recipe)).toBe(before)
    }
  })
  it('does not infer prewet when an edited standard plan mimics its target sequence', () => {
    const recipe = { ...base, ...starter('moccamaster'), method: 'moccamaster' }
    recipe.steps[1].pourTo = 450
    recipe.steps.push({ ...recipe.steps[2], note: 'Сними кувшин.' })
    const before = JSON.stringify(recipe)
    for (const index of [1, 2, 3]) {
      const html = render(recipe, index)
      timed(html)
      expect(html).not.toContain('В резервуар ·')
      expect(html).toContain('Только таймер')
    }
    expect(JSON.stringify(recipe)).toBe(before)
  })
  it('uses a tank and timed cycle for the drip starter without reinterpreting old manual plans', () => {
    const recipe = { ...base, ...starter('drip'), method: 'drip' }
    timed(render(recipe, 0))
    const fill = render(recipe, 1)
    timed(fill)
    expect(fill).toContain('В резервуар · 225 г воды')
    const cycle = render(recipe, 2)
    timed(cycle)
    expect(cycle).not.toContain('В резервуар ·')
    const legacy = { ...recipe, steps: methodSteps('drip', 15, 225, { bloom: 30 }) }
    pour(render(legacy, 0), 45)
    pour(render(legacy, 1), 135)
  })
  it('keeps live V60 targets only during a pour or pause', () => {
    const recipe = { ...base, ...starter('v60'), method: 'v60' }
    timed(render(recipe, 0, 'idle'))
    pour(render(recipe, 0), 45)
    pour(render(recipe, 1, 'pause'), 150)
    timed(render(recipe, 2, 'done'))
  })
})

describe('Switch capacity before start', () => {
  const recipe: Recipe = { ...base, ...starter('hario-switch'), method: 'hario-switch', waterG: 383, steps: [
    { duration: 30, pourTo: 100, valve: 'open' },
    { duration: 30, pourTo: 150, valve: 'closed' },
    { duration: 60, pourTo: 300, valve: 'closed' },
    { duration: 30, pourTo: 300, valve: 'open' },
    { duration: 30, pourTo: 383, valve: 'closed' },
  ] }
  it('counts consecutive closed additions together, excluding earlier and later pours', () => {
    expect(render(recipe, 0, 'idle')).toContain('200 г воды')
    expect(render(recipe, 0)).not.toContain('Вместимость Switch')
  })
  it('does not infer a valve state or a missing target from the total', () => {
    for (const steps of [recipe.steps.slice(0, 3), [{ duration: 120, pourTo: 383 }]]) {
      expect(render({ ...recipe, steps }, 0, 'idle')).toContain('Объём залива при закрытом клапане неизвестен')
    }
    expect(render({ ...recipe, steps: [{ duration: 60, pourTo: 383, valve: 'open' }] }, 0, 'idle'))
      .not.toContain('Вместимость Switch')
  })
})


describe('Guided Switch single manual valve action', () => {
  it('removes only a matching leading duplicate, preserving further instructions', () => {
    expect(switchActionNote('Закрой клапан. Залей всю воду и дай кофе настояться.', 'closed')).toBe('Залей всю воду и дай кофе настояться.')
    expect(switchActionNote('Открой клапан и слей.', 'open')).toBe('Слей.')
    expect(switchActionNote('Клапан: открой вручную', 'open')).toBe('')
    expect(switchActionNote('Клапан: закрой вручную. Залей воду.', 'closed')).toBe('Залей воду.')
    expect(switchActionNote('Залей 50 г воды.', 'closed')).toBe('Залей 50 г воды.')
    expect(switchActionNote('Закрой клапан не до конца.', 'closed')).toBe('Закрой клапан не до конца.')
    expect(switchActionNote('Открой клапан. Дальше залей воду.', 'closed')).toBe('Открой клапан. Дальше залей воду.')
  })
})
