import { describe, expect, it } from 'vitest'
import { hasPackageLabel, readPackageLabel } from './packageLabel'
import { buildPackageLabelPrompt } from './prompt'

describe('reading a bag before choosing a brewing method', () => {
  it('keeps bounded, verifiable label fields and drops unsolicited recipe data', () => {
    expect(readPackageLabel({
      name: '  Kivu\n', origin: 'Руанда', roastLevel: 'light', process: 'washed', roastDate: '2026-12-01',
      notes: 'ягоды', id: 'foreign', tempC: 100, waterTdsBand: 'low',
    })).toEqual({ name: 'Kivu', origin: 'Руанда', roastLevel: 'light', process: 'washed', roastDate: '2026-12-01', notes: 'ягоды' })
  })
  it('does not fill unknown facts and rejects impossible dates', () => {
    const label = readPackageLabel({ roastLevel: 'darkish', process: 'guess', roastDate: '2026-02-31', origin: 1 })!
    expect(hasPackageLabel(label)).toBe(false)
    expect(label).toEqual({ name: '', origin: '', notes: '' })
    expect(readPackageLabel(['not an object'])).toBeNull()
    expect(buildPackageLabelPrompt()).toContain('Не рассчитывай рецепт')
  })
})
