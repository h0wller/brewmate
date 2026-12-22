import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { SwitchTrialPreview } from './SwitchTrialPreview'
import { makeTrial } from './brewlog/cupDecision'
import type { RepeatPlan } from './brewlog/repeatPlan'

const plan: RepeatPlan = {
  title: 'Switch', method: 'hario-switch', doseG: 15, waterG: 250, tempC: 92, grind: { size: 'medium' },
  steps: [{ duration: 120, pourTo: 250, valve: 'closed' }, { duration: 60, pourTo: 250, valve: 'open' }],
}

it('shows the changed serving and the unchanged Switch settings before creating the trial', () => {
  const view = renderToStaticMarkup(<SwitchTrialPreview plan={plan} field="doseG"
    next={makeTrial(plan, 23, 'draft', 0, 'doseG')} />)
  for (const text of ['15 → 23 г', '250 → 383 г', '92 °C', 'средний', '2:00', 'вместимость']) {
    expect(view).toContain(text)
  }
})

it('does not infer a valve time or a grinder setting from a legacy note or a grind label', () => {
  const legacy = { ...plan, steps: [{ duration: 120, pourTo: 250, note: 'Открыть в 2:00' }], tempC: 0 }
  const view = renderToStaticMarkup(<SwitchTrialPreview plan={legacy} field="grind"
    next={makeTrial(legacy, '18 делений', 'draft', 0, 'grind')} />)
  expect(view).toContain('18 делений')
  expect(view).toContain('не указана')
  expect(view).not.toContain('0 °C')
  expect(view).not.toContain('2:00')
})

it('shows the new ratio and the unchanged coffee dose when adjusting water', () => {
  const view = renderToStaticMarkup(<SwitchTrialPreview plan={plan} field="waterG" next={makeTrial(plan, 270, 'draft', 0, 'waterG')} />)
  expect(view).toContain('1:16,67 → 1:18')
  expect(view).toContain('15 г')
  expect(view).toContain('250 → 270 г')
})
