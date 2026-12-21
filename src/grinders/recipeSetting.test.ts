import { describe, expect, it } from 'vitest'
import { matchRecipeGrinder, recipeGrindView } from './recipeSetting'
import type { Grind, GrinderProfile } from '../types'

const profile = (calibration: GrinderProfile['calibration'], grinder: Grind['grinder'] = { id: 'comandante-c40', label: 'Comandante C40' }): GrinderProfile =>
  ({ grinder, calibration })

describe('recipe grind source priority', () => {
  it('keeps the saved user setting first and does not replace it with profile calibration', () => {
    const view = recipeGrindView(
      { grinder: { id: 'comandante-c40', label: 'Comandante C40' }, size: 'medium', setting: '24 клика' },
      profile({ medium: '26 клика' }),
    )
    expect(view.saved).toBe('24 клика')
    expect(view.missing).toBe(false)
    expect(view.offer).toBeUndefined()
    expect(view.grinderMismatch).toBe(false)
  })

  it('offers exact personal calibration only for the same grinder profile and category', () => {
    const view = recipeGrindView(
      { grinder: { id: 'comandante-c40', label: 'Comandante C40' }, size: 'medium' },
      profile({ medium: '24 клика' }),
    )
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

  it('marks approximate calibration and approximate saved values as references, not settings', () => {
    const calibrated = recipeGrindView(
      { grinder: { id: 'comandante-c40', label: 'Comandante C40' }, size: 'medium' },
      profile({ medium: '≈ 26 кл.' }),
    )
    expect(calibrated.missing).toBe(true)
    expect(calibrated.offer).toBeUndefined()
    expect(calibrated.profileApprox).toBe('≈ 26 кл.')

    const stored = recipeGrindView(
      { grinder: { id: 'comandante-c40', label: 'Comandante C40' }, size: 'medium', setting: '≈ 26 кл.' },
      profile({ medium: '24 клика' }),
    )
    expect(stored.saved).toBeUndefined()
    expect(stored.savedApprox).toBe('≈ 26 кл.')
    expect(stored.offer).toBe('24 клика')
  })

  it('matches legacy profiles without IDs by model and rejects custom or missing profiles', () => {
    expect(matchRecipeGrinder({ id: 'comandante-c40', label: 'Comandante C40' }, { id: 'comandante-c40', label: 'Comandante C40' })).toBe('same')
    expect(matchRecipeGrinder({ id: 'custom', label: 'Моя' }, { id: 'custom', label: 'Моя' })).toBe('unconfirmed')
    expect(matchRecipeGrinder(undefined, { id: 'comandante-c40' })).toBe('none')
    const view = recipeGrindView({ setting: '15 кликов', size: 'medium' }, profile({ medium: '24 клика' }))
    expect(view.offer).toBeUndefined()
    expect(view.grinderMismatch).toBe(true)
  })

  it('offers calibration for an explicitly matching profile and category only', () => {
    const sameProfile = {
      id: 'comandante-c40', label: 'Дом', profileId: '01234567-1234-4321-8123-456789abcdef',
    }
    const exact = recipeGrindView(
      { grinder: sameProfile, size: 'medium' },
      profile({ medium: '24 клика', coarse: '36 кликов' }, sameProfile),
    )
    expect(exact.match).toBe('same')
    expect(exact.offer).toBe('24 клика')

    const wrongSize = recipeGrindView(
      { grinder: sameProfile, size: 'medium' },
      profile({ coarse: '36 кликов' }, sameProfile),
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
