import { describe, expect, it } from 'vitest'
import { matchRecipeGrinder, recipeGrindView } from './recipeSetting'
import type { Grind, GrinderProfile } from '../types'

const profile = (calibration: GrinderProfile['calibration'], grinder: Grind['grinder'] = { id: 'comandante-c40', label: 'Comandante C40' }): GrinderProfile =>
  ({ grinder, calibration })
const HOME = {
  id: 'comandante-c40', label: 'Дом', profileId: '01234567-1234-4321-8123-456789abcdef',
}
const LEGACY_HOME = { id: 'comandante-c40', label: 'Дом' }

describe('recipe grind source priority', () => {
  it('keeps the saved user setting first and does not replace it with profile calibration', () => {
    const view = recipeGrindView(
      { grinder: HOME, size: 'medium', setting: '48' },
      profile({ medium: '51' }, HOME),
    )
    expect(view.saved).toBe('48')
    expect(view.savedApprox).toBeUndefined()
    expect(view.missing).toBe(false)
    expect(view.offer).toBeUndefined()
    expect(view.match).toBe('same')
    expect(view.grinderMismatch).toBe(false)
  })

  it('offers exact personal calibration only for the same grinder profile and category', () => {
    const view = recipeGrindView(
      { grinder: HOME, size: 'medium' },
      profile({ medium: '24 клика' }, HOME),
    )
    expect(view.match).toBe('same')
    expect(view.missing).toBe(true)
    expect(view.offer).toBe('24 клика')
    expect(view.sizeLabel).toBe('средний')
    expect(view.grinderLabel).toBe('Comandante C40')
  })

  it('never offers calibration for another model or unconfirmed profile', () => {
    const other = recipeGrindView(
      { grinder: { id: 'comandante-c40' }, size: 'medium' },
      profile({ medium: '18 кликов' }, { id: 'timemore-c3' }),
    )
    expect(other.offer).toBeUndefined()
    expect(other.grinderMismatch).toBe(true)
    expect(other.match).toBe('different')

    const renamed = recipeGrindView(
      { grinder: { id: 'comandante-c40', label: 'Comandante C40' }, size: 'medium' },
      profile({ medium: '24 клика' }, { id: 'comandante-c40', label: 'Офис', profileId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }),
    )
    expect(renamed.offer).toBeUndefined()
    expect(renamed.match).toBe('unconfirmed')
    expect(renamed.grinderMismatch).toBe(true)
  })

  it('marks approximate calibration as a reference, not a setting', () => {
    const calibrated = recipeGrindView(
      { grinder: HOME, size: 'medium' },
      profile({ medium: '≈ 26 кл.' }, HOME),
    )
    expect(calibrated.missing).toBe(true)
    expect(calibrated.offer).toBeUndefined()
    expect(calibrated.profileApprox).toBe('≈ 26 кл.')
  })

  it('keeps a saved approximate value as a reference, not a setting', () => {
    const view = recipeGrindView(
      { grinder: LEGACY_HOME, size: 'medium', setting: '≈ 46' },
      profile({ medium: '51' }, LEGACY_HOME),
    )
    expect(view.saved).toBeUndefined()
    expect(view.savedApprox).toBe('≈ 46')
    expect(view.offer).toBeUndefined()
    expect(view.match).toBe('unconfirmed')
    expect(view.missing).toBe(true)
  })

  it('does not confirm legacy profiles without IDs even when model and name match', () => {
    expect(matchRecipeGrinder(
      { id: 'comandante-c40', label: 'Comandante C40' },
      { id: 'comandante-c40', label: 'Comandante C40' },
    )).toBe('unconfirmed')
    expect(matchRecipeGrinder(LEGACY_HOME, LEGACY_HOME)).toBe('unconfirmed')
    expect(matchRecipeGrinder({ id: 'custom', label: 'Моя' }, { id: 'custom', label: 'Моя' })).toBe('unconfirmed')
    expect(matchRecipeGrinder(undefined, { id: 'comandante-c40' })).toBe('none')
    const view = recipeGrindView({ setting: '15 кликов', size: 'medium' }, profile({ medium: '24 клика' }))
    expect(view.offer).toBeUndefined()
    expect(view.grinderMismatch).toBe(true)
  })

  it('offers calibration for an explicitly matching profile and category only', () => {
    const exact = recipeGrindView(
      { grinder: HOME, size: 'medium' },
      profile({ medium: '24 клика', coarse: '36 кликов' }, HOME),
    )
    expect(exact.match).toBe('same')
    expect(exact.offer).toBe('24 клика')

    const wrongSize = recipeGrindView(
      { grinder: HOME, size: 'medium' },
      profile({ coarse: '36 кликов' }, HOME),
    )
    expect(wrongSize.offer).toBeUndefined()
    expect(wrongSize.profileApprox).toBeUndefined()

    const custom = recipeGrindView(
      { size: 'medium' },
      profile({ medium: '24 клика' }, { id: 'custom', label: 'Моя' }),
      { id: 'custom', label: 'Моя' },
    )
    expect(custom.offer).toBe('24 клика')
    expect(custom.grinderLabel).toBe('Моя')
  })

  it('keeps old string recipes compatible without attaching another profile', () => {
    const legacy = { setting: 'Comandante 24 клика' }
    const view = recipeGrindView(legacy, profile({ medium: '18 кликов' }))
    expect(view.hasGrind).toBe(true)
    expect(view.saved).toBe('Comandante 24 клика')
    expect(view.savedApprox).toBeUndefined()
    expect(view.offer).toBeUndefined()
    expect(view.grinderMismatch).toBe(true)
    expect(view.missing).toBe(false)
  })

  it('does not confirm an old recipe without profileId against the active profile of the same model and name', () => {
    const active = profile({ medium: '51' }, LEGACY_HOME)
    const view = recipeGrindView(
      { grinder: LEGACY_HOME, size: 'medium' },
      active,
    )
    expect(view.match).toBe('unconfirmed')
    expect(view.offer).toBeUndefined()
    expect(view.grinderMismatch).toBe(true)
  })

  it('keeps a manually saved legacy 48 from the plan without offering active calibration', () => {
    const view = recipeGrindView(
      { grinder: LEGACY_HOME, size: 'medium', setting: '48' },
      profile({ medium: '51' }, LEGACY_HOME),
    )
    expect(view.saved).toBe('48')
    expect(view.offer).toBeUndefined()
    expect(view.match).toBe('unconfirmed')
    expect(view.grinderMismatch).toBe(true)
    expect(view.missing).toBe(false)
  })

  it('keeps an explicitly selected profile in a new recipe working', () => {
    const view = recipeGrindView(
      { size: 'medium' },
      profile({ medium: '51' }, LEGACY_HOME),
      LEGACY_HOME,
    )
    expect(view.match).toBe('same')
    expect(view.offer).toBe('51')
    expect(view.grinderMismatch).toBe(false)
  })

  it('keeps same profileId with a mismatched label unconfirmed', () => {
    const renamed = { ...HOME, label: 'Офис' }
    const view = recipeGrindView(
      { grinder: HOME, size: 'medium' },
      profile({ medium: '51' }, renamed),
    )
    expect(view.match).toBe('unconfirmed')
    expect(view.offer).toBeUndefined()
    expect(view.grinderMismatch).toBe(true)
  })

  it('does not confirm a legacy saved setting for a new profile of the same model', () => {
    const newProfile = {
      id: 'comandante-c40', label: 'Новая C40', profileId: '44444444-4444-4444-8444-444444444444',
    }
    const view = recipeGrindView(
      { grinder: { id: 'comandante-c40', label: 'Comandante C40' }, size: 'medium', setting: '24 клика' },
      profile({ medium: '18 кликов' }, newProfile),
    )
    expect(view.saved).toBe('24 клика')
    expect(view.match).toBe('unconfirmed')
    expect(view.grinderMismatch).toBe(true)
    expect(view.offer).toBeUndefined()
  })

  it('keeps a converter-saved approximate value as a reference for a new grinder', () => {
    const newGrinder = {
      id: 'timemore-c3', label: 'Новая C3', profileId: '55555555-5555-4555-8555-555555555555',
    }
    const view = recipeGrindView(
      { grinder: { id: 'timemore-c3' }, size: 'medium', setting: '≈ 22 клика' },
      profile({ medium: '18 кликов' }, newGrinder),
    )
    expect(view.saved).toBeUndefined()
    expect(view.savedApprox).toBe('≈ 22 клика')
    expect(view.missing).toBe(true)
    expect(view.match).toBe('unconfirmed')
    expect(view.grinderMismatch).toBe(true)
    expect(view.offer).toBeUndefined()
  })
})

describe('legacy approximation source classification', () => {
  it.each(['~', '≈'])('keeps %s as reference without changing raw plan or profile', (prefix) => {
    const grind: Grind = { grinder: HOME, size: 'medium', setting: `  ${prefix} 46` }
    const personal = profile({ medium: `  ${prefix} 51` }, HOME)
    const before = JSON.stringify({ grind, personal })
    const view = recipeGrindView(grind, personal)
    expect(view.saved).toBeUndefined()
    expect(view.savedApprox).toBe(`${prefix} 46`)
    expect(view.offer).toBeUndefined()
    expect(view.profileApprox).toBe(`${prefix} 51`)
    expect(view.missing).toBe(true)
    expect(JSON.stringify({ grind, personal })).toBe(before)
  })
})
