import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { BrewLog } from './types'
import { LogView } from './LogView'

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
      onRepeat={() => ({ recipeId: 'repeat' })}
      onRepeatCommitted={() => undefined}
      onCheckGrind={() => undefined}
      onDelete={() => true}
      onDeleteCommitted={() => undefined}
      onMakeTrial={() => undefined}
    />,
  )
}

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
        onRepeat={() => ({ recipeId: 'repeat' })}
      onRepeatCommitted={() => undefined}
        onCheckGrind={() => undefined}
        onDelete={() => true}
      onDeleteCommitted={() => undefined}
        onMakeTrial={() => undefined}
      />,
    )
    expect(html).not.toContain('Контролируемая проба')
    expect(html).toContain('запись недоступна')
  })
})
