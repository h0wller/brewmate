import { describe, expect, it } from 'vitest'
import type { BrewLog } from '../types'
import { createBrewLogProvenance, updateBrewLogWithProvenance } from './provenance'

const baseLog = (extra: Partial<BrewLog> = {}): BrewLog => ({
  id: 'log-1',
  recipeId: 'recipe-1',
  title: 'V60 Ethiopia',
  method: 'v60',
  doseG: 18,
  waterG: 288,
  tempC: 93,
  grind: { grinder: { id: 'c40' }, setting: '22 clicks' },
  steps: [{ duration: 45, pourTo: 54 }],
  beanId: 'bean-1',
  beanRoastDate: '2026-11-20',
  waterTdsBand: 'low',
  startedAt: 1_000,
  durationS: 180,
  finalG: 240,
  curve: [{ t: 0, g: 0 }, { t: 180, g: 240 }],
  createdAt: 181_000,
  updatedAt: 181_000,
  ...extra,
})

describe('createBrewLogProvenance', () => {
  it('marks recipe snapshots, timer values, derived start time and final curve point separately', () => {
    const provenance = createBrewLogProvenance(baseLog(), 181_000)

    expect(provenance.version).toBe(1)
    expect(provenance.fields).toMatchObject({
      title: { kind: 'recipe_snapshot', capturedAtMs: 181_000, recipeId: 'recipe-1' },
      method: { kind: 'recipe_snapshot', capturedAtMs: 181_000, recipeId: 'recipe-1' },
      doseG: { kind: 'recipe_snapshot', recipeId: 'recipe-1' },
      waterG: { kind: 'recipe_snapshot', recipeId: 'recipe-1' },
      tempC: { kind: 'recipe_snapshot', recipeId: 'recipe-1' },
      grind: { kind: 'recipe_snapshot', recipeId: 'recipe-1' },
      steps: { kind: 'recipe_snapshot', recipeId: 'recipe-1' },
      beanId: { kind: 'recipe_snapshot', recipeId: 'recipe-1' },
      beanRoastDate: { kind: 'recipe_snapshot', recipeId: 'recipe-1' },
      waterTdsBand: { kind: 'user_selected', context: 'brew_context', capturedAtMs: 181_000 },
      durationS: { kind: 'timer', clock: 'app_wall_clock', capturedAtMs: 181_000 },
      startedAt: {
        kind: 'derived',
        operation: 'created_at_minus_duration',
        version: 1,
        inputs: ['createdAt', 'durationS'],
      },
      finalG: {
        kind: 'calculated',
        operation: 'last_curve_sample',
        version: 1,
        inputs: ['curve'],
      },
    })
    expect(provenance.fields?.beanName).toBeUndefined()
    expect(provenance.fields?.rating).toBeUndefined()
    expect(provenance.fields?.taste).toBeUndefined()
    expect(provenance.fields?.notes).toBeUndefined()
  })

  it('does not claim recipe origin or a measured yield when source data is absent or inconsistent', () => {
    const provenance = createBrewLogProvenance(baseLog({
      recipeId: undefined,
      curve: undefined,
    }), 200_000)

    expect(provenance.fields?.title).toBeUndefined()
    expect(provenance.fields?.beanId).toBeUndefined()
    expect(provenance.fields?.finalG).toBeUndefined()
    expect(provenance.fields?.durationS).toMatchObject({ kind: 'timer' })
    expect(provenance.fields?.startedAt).toMatchObject({ kind: 'derived' })
  })

  it('does not assign calculated provenance if finalG is not the final curve point', () => {
    const provenance = createBrewLogProvenance(baseLog({ finalG: 239 }), 181_000)
    expect(provenance.fields?.finalG).toBeUndefined()
  })
})

describe('updateBrewLogWithProvenance', () => {
  const original = () => {
    const log = baseLog()
    return { ...log, provenance: createBrewLogProvenance(log, log.createdAt) }
  }

  it('atomically updates latest rating, taste and notes provenance without recording history', () => {
    const updated = updateBrewLogWithProvenance(original(), {
      rating: 4,
      taste: 'balanced',
      notes: 'Clean cup',
    }, 190_000)

    expect(updated).toMatchObject({
      rating: 4,
      taste: 'balanced',
      notes: 'Clean cup',
      provenance: {
        version: 1,
        fields: {
          rating: { kind: 'user_reported', capturedAtMs: 190_000 },
          taste: { kind: 'user_reported', capturedAtMs: 190_000 },
          notes: { kind: 'user_reported', capturedAtMs: 190_000 },
        },
      },
    })
    expect(updated.provenance?.fields?.title).toEqual(original().provenance?.fields?.title)
    expect('history' in (updated.provenance ?? {})).toBe(false)
  })

  it('adds provenance only for fields edited in a legacy log without attributing untouched values', () => {
    const legacy = baseLog({ provenance: undefined })
    const updated = updateBrewLogWithProvenance(legacy, { rating: 4 }, 195_000)

    expect(updated.provenance?.fields).toEqual({
      rating: { kind: 'user_reported', capturedAtMs: 195_000 },
    })
  })

  it('records bean association as user-selected and keeps other fields unchanged', () => {
    const updated = updateBrewLogWithProvenance(original(), {
      beanId: 'bean-2',
      beanName: 'Kenya Nyeri',
      beanRoastDate: '2026-11-28',
    }, 200_000)

    expect(updated.provenance?.fields?.beanId).toEqual({
      kind: 'user_selected', capturedAtMs: 200_000, context: 'bean_association',
    })
    expect(updated.provenance?.fields?.beanName).toEqual(updated.provenance?.fields?.beanId)
    expect(updated.provenance?.fields?.beanRoastDate).toEqual(updated.provenance?.fields?.beanId)
    expect(updated.provenance?.fields?.title).toEqual(original().provenance?.fields?.title)
  })

  it('blocks tracked edits on an unknown future provenance version instead of downgrading it', () => {
    const future = {
      version: 2,
      fields: { rating: { kind: 'verified_review', proof: 'opaque' } },
      verifier: { algorithm: 'future-v2', signature: 'opaque' },
    }
    const log = baseLog({
      provenance: future as unknown as BrewLog['provenance'],
    })

    const updated = updateBrewLogWithProvenance(log, { rating: 5 }, 205_000)

    expect(updated).toBe(log)
    expect(updated.rating).toBeUndefined()
    expect(updated.provenance).toEqual(future)
  })

  it('switches edited recipe fields to user_edited provenance', () => {
    const updated = updateBrewLogWithProvenance(original(), { title: 'V60 adjusted' }, 210_000)
    expect(updated.provenance?.fields?.title).toEqual({
      kind: 'user_edited', capturedAtMs: 210_000,
    })
    expect(updated.provenance?.fields?.method).toEqual(original().provenance?.fields?.method)
  })

  it('removes provenance when a value is cleared and retains untouched provenance', () => {
    const updated = updateBrewLogWithProvenance(original(), {
      rating: undefined,
      taste: undefined,
      notes: '',
      beanId: undefined,
      beanName: undefined,
    }, 220_000)

    expect(updated.provenance?.fields?.rating).toBeUndefined()
    expect(updated.provenance?.fields?.taste).toBeUndefined()
    expect(updated.provenance?.fields?.notes).toBeUndefined()
    expect(updated.provenance?.fields?.beanId).toBeUndefined()
    expect(updated.provenance?.fields?.beanName).toBeUndefined()
    expect(updated.provenance?.fields?.title).toEqual(original().provenance?.fields?.title)
  })

  it('replaces only the current field source and keeps no previous-value event', () => {
    const first = updateBrewLogWithProvenance(original(), { rating: 3 }, 230_000)
    const second = updateBrewLogWithProvenance(first, { rating: 5 }, 240_000)

    expect(second.rating).toBe(5)
    expect(second.provenance?.fields?.rating).toEqual({
      kind: 'user_reported', capturedAtMs: 240_000,
    })
    expect(Object.keys(second.provenance ?? {})).toEqual(['version', 'fields'])
  })
})
