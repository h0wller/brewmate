import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { BrewLog } from './types'
import { LogView } from './LogView'
import { createBrewLogProvenance } from './brewlog/provenance'

const log = (p: Partial<BrewLog> = {}): BrewLog => ({
  id: 'log-1',
  title: 'Ethiopia · Moccamaster',
  method: 'moccamaster',
  doseG: 20,
  waterG: 334,
  tempC: 94,
  grind: { grinder: { id: 'comandante-c40' }, setting: '28 clicks', size: 'medium_coarse' },
  steps: [{ duration: 240, pourTo: 334, note: 'machine cycle' }],
  startedAt: 1,
  durationS: 240,
  createdAt: 1,
  ...p,
})

function renderTrial(source: BrewLog, trial: BrewLog): string {
  return renderToStaticMarkup(
    <LogView
      log={trial}
      sourceLog={source}
      history={[source, trial]}
      beans={[]}
      onChange={() => true}
      onBack={() => undefined}
      onRepeat={() => undefined}
      onCheckGrind={() => undefined}
      onDelete={() => true}
      onMakeTrial={() => undefined}
    />,
  )
}

it('does not present a missing step as a measured pour or an observed zero', () => {
  const cup = log({
    method:'v60', waterG:200,
    steps:[{duration:10,pourTo:50},{duration:10,pourTo:100},{duration:10,pourTo:150},{duration:10,pourTo:200}],
    curve:[{t:0,g:0},{t:10,g:50},{t:30,g:150},{t:40,g:150}],
  })
  const html = renderTrial(log({id:'source'}), cup)
  expect(html).toContain('<caption>Шаги заваривания</caption>')
  expect(html).toContain('<th scope="col">План</th><th scope="col">По весам <small>оценка</small></th>')
  expect(html.match(/class="log-step-plan"><span>50 г<\/span><small>5\.0 г\/с<\/small>/g)).toHaveLength(4)
  expect(html.match(/class="log-step-observed"><span class="small">Нет данных<\/span>/g)).toHaveLength(2)
  expect(html).toContain('class="log-step-observed"><span>50 г</span><small>5.0 г/с</small>')
  expect(html).toContain('class="log-step-observed"><span>0 г</span><small>0.0 г/с</small>')
})

describe('LogView trial honesty', () => {
  it('does not label a trial that also changed temperature as controlled', () => {
    const source = log({ id: 'source', taste: 'sour', rating: 3 })
    const trial = log({
      id: 'trial-mixed', taste: 'balanced', rating: 4, tempC: 96,
      trial: { sourceLogId: 'source', variable: 'grind', baselineTaste: 'sour' },
    })
    const html = renderTrial(source, trial)
    expect(html).toContain('Проба с несколькими изменениями')
    expect(html).toContain('температура')
    expect(html).not.toContain('Контролируемая проба')
  })

  it('keeps the controlled label for a clean single-variable trial', () => {
    const source = log({ id: 'source', taste: 'sour', rating: 3 })
    const trial = log({
      id: 'trial-clean', taste: 'balanced', rating: 4,
      grind: { grinder: { id: 'comandante-c40' }, setting: undefined, size: 'medium' },
      trial: { sourceLogId: 'source', variable: 'grind', baselineTaste: 'sour' },
    })
    const html = renderTrial(source, trial)
    expect(html).toContain('Контролируемая проба')
    expect(html).not.toContain('Проба с несколькими изменениями')
  })

  it('does not claim control when the source cup is unavailable', () => {
    const trial = log({
      id: 'trial-orphan', taste: 'balanced', rating: 4,
      trial: { sourceLogId: 'missing', variable: 'grind', baselineTaste: 'sour' },
    })
    const html = renderToStaticMarkup(
      <LogView
        log={trial}
        history={[trial]}
        beans={[]}
        onChange={() => true}
        onBack={() => undefined}
        onRepeat={() => undefined}
        onCheckGrind={() => undefined}
        onDelete={() => true}
        onMakeTrial={() => undefined}
      />,
    )
    expect(html).not.toContain('Контролируемая проба')
    expect(html).toContain('запись недоступна')
  })
})

describe('LogView saved mass provenance', () => {
  it('distinguishes a legacy mass from a proven last scale reading', () => {
    const source = log({ id: 'source' })
    const imported = log({ finalG: 280, curve: [{ t: 0, g: 0 }, { t: 180, g: 280 }] })
    const html = renderTrial(source, imported)
    expect(html).toContain('Сохранённая масса: 280 г (источник не подтверждён)')
    expect(html).not.toContain('Последняя точка графика веса')
    const verified = renderTrial(source, { ...imported, provenance: createBrewLogProvenance(imported, 1000) })
    expect(verified).toContain('Последняя точка графика веса: 280 г')
    expect(verified).not.toContain('Сохранённая масса: 280 г')
  })
})

it('shows planned Switch positions alongside the recorded curve without inferring a valve from old notes', () => {
  const cup = log({
    method: 'hario-switch',
    steps: [
      { duration: 120, pourTo: 334, valve: 'closed', note: 'Выдержать' },
      { duration: 120, pourTo: 334, note: 'Открыть клапан' },
    ],
    curve: [{ t: 0, g: 0 }, { t: 240, g: 334 }],
  })
  const html = renderTrial(log({ id: 'source' }), cup)
  expect(html).toContain('Выдержать · Клапан закрыт по плану')
  expect(html).toContain('Открыть клапан · Клапан не указан по плану')
})

it.each(['v60', 'hario-switch'] as const)('shows taste before the single next action and collapsed measurements for %s', method => {
  const cup = log({ method, taste: 'sour' })
  const html = renderTrial(cup, { ...cup, provenance: createBrewLogProvenance(cup, 2) })
  const taste = html.indexOf('Как получилась чашка?')
  const decision = html.indexOf('aria-label="Быстрая оценка"')
  expect(taste).toBeGreaterThan(-1)
  expect(decision).toBeGreaterThan(taste)
  expect(html.indexOf('<summary>Измерения TDS и EY</summary>')).toBeGreaterThan(decision)
  expect(html.match(/aria-label="Быстрая оценка"/g)).toHaveLength(1)
  expect(html).not.toContain('Создать отдельный пробный рецепт')
  expect(html).not.toContain('Создать рецепт для повторной проверки')
  expect(html).not.toContain('Кисло — помол мельче')
})

describe('LogView study measurement surface', () => {
  function withStudy<T>(render: () => T): T {
    const global = globalThis as { document?: unknown }
    const previous = global.document
    global.document = { documentElement: { dataset: { recipeStudy: 'recipe32' } } }
    try { return render() } finally {
      if (previous === undefined) delete global.document
      else global.document = previous
    }
  }
  const completeCup = log({
    id: 'saved-v60', method: 'v60', taste: 'sour', doseG: 15, waterG: 250,
    steps: [{ duration: 45, pourTo: 45 }, { duration: 105, pourTo: 250 }],
  })

  it('opens the study measurement task directly after taste and Enso without a disclosure', () => {
    const html = withStudy(() => renderTrial(completeCup, completeCup))
    const taste = html.indexOf('Как получилась чашка?')
    const decision = html.indexOf('aria-label="Быстрая оценка"')
    const measurement = html.indexOf('Замер TDS и EY')
    expect(taste).toBeGreaterThan(-1)
    expect(decision).toBeGreaterThan(taste)
    expect(measurement).toBeGreaterThan(decision)
    expect(html).toContain('extraction-study')
    expect(html).toContain('Добавить замер')
    expect(html).not.toContain('<summary>Измерения TDS и EY</summary>')
  })

  it('keeps the previous disclosure path for an incomplete study plan', () => {
    const incomplete = log({ id: 'incomplete', method: 'v60', taste: 'sour', steps: [] })
    const html = withStudy(() => renderTrial(incomplete, incomplete))
    expect(html).toContain('<summary>Измерения TDS и EY</summary>')
    expect(html).not.toContain('extraction-study')
  })
})
