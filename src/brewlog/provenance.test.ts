import { describe, expect, it } from 'vitest'
import type { BrewLog } from '../types'
import { createBrewLogProvenance, hasUserReportedBrewLogField, sanitizeBrewLogProvenance, updateBrewLogWithProvenance } from './provenance'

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


  it('does not assign derived provenance if startedAt does not match createdAt minus duration', () => {
    const provenance = createBrewLogProvenance(baseLog({ startedAt: 999 }), 181_000)
    expect(provenance.fields?.startedAt).toBeUndefined()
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

  it('preserves additive v1 provenance keys when a tracked field is edited', () => {
    const extension = { algorithm: 'future-v1-extension', payload: { retained: true } }
    const log = baseLog({
      provenance: {
        version: 1,
        fields: { title: { kind: 'recipe_snapshot', capturedAtMs: 181_000, recipeId: 'recipe-1' } },
        extension,
      } as unknown as BrewLog['provenance'],
    })

    const updated = updateBrewLogWithProvenance(log, { rating: 4 }, 230_000)

    expect(updated.provenance).toMatchObject({
      version: 1,
      extension,
      fields: {
        title: { kind: 'recipe_snapshot', capturedAtMs: 181_000, recipeId: 'recipe-1' },
        rating: { kind: 'user_reported', capturedAtMs: 230_000 },
      },
    })
  })

  it('retains additive v1 provenance metadata when the last known field source is cleared', () => {
    const extension = { verifier: 'future-client', signature: 'opaque' }
    const log = baseLog({
      provenance: {
        version: 1,
        fields: { notes: { kind: 'user_reported', capturedAtMs: 181_000 } },
        extension,
      } as unknown as BrewLog['provenance'],
    })

    const updated = updateBrewLogWithProvenance(log, { notes: '' }, 240_000)

    expect(updated.provenance).toMatchObject({ version: 1, fields: {}, extension })
  })

})

describe('sanitizeBrewLogProvenance — scale evidence arithmetic invariant', () => {
  const evidence = (deviceValueG: number, siteTareOffsetG: number) => ({
    version: 1 as const,
    kind: 'instrument_reading' as const,
    instrument: { type: 'scale' as const, transport: 'web_bluetooth' as const, driverId: 'bookoo' },
    sourceUnit: 'г' as const,
    deviceValueG,
    siteTareOffsetG,
    deviceStable: true,
    receivedAtMs: 1_000,
  })

  it('retains evidence whose recorded grams equal the rounded device-minus-tare value', () => {
    const log = baseLog({ curve: [{ t: 10, g: 24, evidence: evidence(25.5, 1.5) }] })

    const result = sanitizeBrewLogProvenance(log)

    expect(result.curve?.[0].evidence).toEqual(evidence(25.5, 1.5))
  })

  it('retains evidence within the timer curve one-decimal rounding', () => {
    // 25.56 - 1.5 = 24.06, rounded to the curve's 0.1 g precision.
    const log = baseLog({ curve: [{ t: 10, g: 24.1, evidence: evidence(25.56, 1.5) }] })

    const result = sanitizeBrewLogProvenance(log)

    expect(result.curve?.[0].evidence).toEqual(evidence(25.56, 1.5))
  })

  it('strips evidence when grams contradict the device-minus-tare value but keeps the point', () => {
    const log = baseLog({ curve: [{ t: 10, g: 999, evidence: evidence(25.5, 1.5) }] })

    const result = sanitizeBrewLogProvenance(log)

    expect(result.curve?.[0]).toEqual({ t: 10, g: 999 })
  })

  it('strips evidence when the containing sample has no finite gram value', () => {
    const log = baseLog({
      curve: [{ t: 10, evidence: evidence(25.5, 1.5) } as unknown as { t: number; g: number }],
    })

    const result = sanitizeBrewLogProvenance(log)

    expect(result.curve?.[0]).toEqual({ t: 10 })
  })

  it('drops malformed v1 evidence without touching valid neighbours or legacy points', () => {
    const log = baseLog({
      curve: [
        { t: 0, g: 0 },
        { t: 5, g: 10, evidence: { version: 1, kind: 'instrument_reading' } },
        { t: 10, g: 24, evidence: evidence(25.5, 1.5) },
      ] as never,
    })

    const result = sanitizeBrewLogProvenance(log)

    expect(result.curve).toEqual([
      { t: 0, g: 0 },
      { t: 5, g: 10 },
      { t: 10, g: 24, evidence: evidence(25.5, 1.5) },
    ])
  })

  it('leaves logs without evidence unchanged', () => {
    const log = baseLog({ curve: [{ t: 0, g: 0 }, { t: 180, g: 240 }] })

    expect(sanitizeBrewLogProvenance(log)).toBe(log)
  })
})

describe('sanitizeBrewLogProvenance — field/source compatibility', () => {
  const user = { kind: 'user_reported', capturedAtMs: 1_000 }
  const recipe = { kind: 'recipe_snapshot', capturedAtMs: 1_000, recipeId: 'recipe-1' }
  const withFields = (fields: Record<string, unknown>) =>
    baseLog({ provenance: { version: 1, fields } as unknown as BrewLog['provenance'] })

  it('drops a v1 block that attributes a field to a source it cannot come from', () => {
    for (const fields of [
      { title: user },
      { rating: recipe },
      { doseG: { kind: 'timer', capturedAtMs: 1_000, clock: 'app_wall_clock' } },
    ]) {
      const result = sanitizeBrewLogProvenance(withFields(fields))

      expect(result.provenance).toBeUndefined()
      expect(result.title).toBe(baseLog().title)
    }
  })

  it('keeps everything the app itself writes on create and on edit', () => {
    const draft = baseLog({
      recipeId: 'recipe-1',
      grind: { setting: '24' } as unknown as BrewLog['grind'],
      beanId: 'bean-1',
      beanName: 'Bean',
      beanRoastDate: '2026-11-01',
      waterTdsBand: 'medium' as BrewLog['waterTdsBand'],
      curve: [{ t: 180, g: 240 }],
      finalG: 240,
    })
    const created = { ...draft, provenance: createBrewLogProvenance({ ...draft, startedAt: 1_000, createdAt: 181_000, durationS: 180 }, 181_000) }
    const edited = updateBrewLogWithProvenance(created, {
      title: 'New', method: 'v60', doseG: 16, waterG: 250, tempC: 92, grind: draft.grind, steps: [],
      beanId: 'bean-2', beanName: 'Other', beanRoastDate: '2026-11-02', waterTdsBand: draft.waterTdsBand,
      rating: 4, taste: 'balanced' as BrewLog['taste'], notes: 'ok',
    }, 200_000)

    expect(sanitizeBrewLogProvenance(created)).toBe(created)
    expect(sanitizeBrewLogProvenance(edited)).toBe(edited)
  })


  it('prunes known field sources whose BrewLog values are absent and preserves additive v1 data', () => {
    const recipeSource = { kind: 'recipe_snapshot', capturedAtMs: 1_000, recipeId: 'recipe-1' }
    const selectedSource = { kind: 'user_selected', capturedAtMs: 1_000, context: 'brew_context' }
    const reportedSource = { kind: 'user_reported', capturedAtMs: 1_000 }
    const extension = { sourceRegistry: 'future-v1-client' }
    const log = baseLog({
      waterTdsBand: undefined,
      rating: undefined,
      provenance: {
        version: 1,
        fields: {
          title: recipeSource,
          waterTdsBand: selectedSource,
          rating: reportedSource,
          futureField: { schema: 'opaque', value: 42 },
        },
        extension,
      } as unknown as BrewLog['provenance'],
    })

    const result = sanitizeBrewLogProvenance(log)

    expect(result.waterTdsBand).toBeUndefined()
    expect(result.rating).toBeUndefined()
    expect(result.provenance?.fields).toEqual({
      title: recipeSource,
      futureField: { schema: 'opaque', value: 42 },
    })
    expect((result.provenance as unknown as Record<string, unknown>).extension).toEqual(extension)
  })

  it('validates derived provenance against current BrewLog values and prunes absent values', () => {
    const sources = {
      startedAt: {
        kind: 'derived' as const,
        calculatedAtMs: 181_000,
        operation: 'created_at_minus_duration' as const,
        version: 1 as const,
        inputs: ['createdAt', 'durationS'] as ['createdAt', 'durationS'],
      },
      finalG: {
        kind: 'calculated' as const,
        calculatedAtMs: 181_000,
        operation: 'last_curve_sample' as const,
        version: 1 as const,
        inputs: ['curve'] as ['curve'],
      },
    }

    const valid = withFields(sources)
    expect(sanitizeBrewLogProvenance(valid)).toBe(valid)

    const wrongStartedAt = withFields(sources)
    wrongStartedAt.startedAt = 999
    const invalidStart = sanitizeBrewLogProvenance(wrongStartedAt)
    expect(invalidStart.provenance).toBeUndefined()
    expect(invalidStart.startedAt).toBe(999)

    const wrongFinalG = withFields(sources)
    wrongFinalG.finalG = 239
    const invalidFinal = sanitizeBrewLogProvenance(wrongFinalG)
    expect(invalidFinal.provenance).toBeUndefined()
    expect(invalidFinal.finalG).toBe(239)

    const missingStartedAt = withFields(sources)
    delete (missingStartedAt as Partial<BrewLog>).startedAt
    const prunedStart = sanitizeBrewLogProvenance(missingStartedAt)
    expect(prunedStart.provenance?.fields?.startedAt).toBeUndefined()
    expect(prunedStart.provenance?.fields?.finalG).toEqual(sources.finalG)

    const missingFinalG = withFields(sources)
    delete (missingFinalG as Partial<BrewLog>).finalG
    const prunedFinal = sanitizeBrewLogProvenance(missingFinalG)
    expect(prunedFinal.provenance?.fields?.finalG).toBeUndefined()
    expect(prunedFinal.provenance?.fields?.startedAt).toEqual(sources.startedAt)
  })

  it('accepts a self-describing estimate on any known field', () => {
    const log = withFields({ finalG: { kind: 'estimated', estimatedAtMs: 1_000, method: 'm', version: '1', inputs: [] } })

    expect(sanitizeBrewLogProvenance(log)).toBe(log)
  })
})


describe('hasUserReportedBrewLogField', () => {
  it('validates rating and taste provenance independently', () => {
    const values = baseLog({ rating: 4, taste: 'balanced' })
    const ratingOnly: BrewLog = {
      ...values,
      provenance: { version: 1, fields: { rating: { kind: 'user_reported', capturedAtMs: 200_000 } } },
    }
    const tasteOnly: BrewLog = {
      ...values,
      provenance: { version: 1, fields: { taste: { kind: 'user_reported', capturedAtMs: 200_000 } } },
    }

    expect(hasUserReportedBrewLogField(ratingOnly, 'rating')).toBe(true)
    expect(hasUserReportedBrewLogField(ratingOnly, 'taste')).toBe(false)
    expect(hasUserReportedBrewLogField(tasteOnly, 'rating')).toBe(false)
    expect(hasUserReportedBrewLogField(tasteOnly, 'taste')).toBe(true)
  })

  it('rejects legacy values, non-reported sources, malformed metadata and unknown future versions', () => {
    const legacy = baseLog({ rating: 5, taste: 'balanced', provenance: undefined })
    const edited: BrewLog = {
      ...legacy,
      provenance: { version: 1, fields: { rating: { kind: 'user_edited', capturedAtMs: 200_000 } } },
    }
    const malformed: BrewLog = {
      ...legacy,
      provenance: { version: 1, fields: { rating: { kind: 'user_reported', capturedAtMs: -1 } } },
    }
    const future = {
      ...legacy,
      provenance: { version: 2, fields: { rating: { kind: 'user_reported', capturedAtMs: 200_000 } } },
    } as unknown as BrewLog

    for (const log of [legacy, edited, malformed, future]) {
      expect(hasUserReportedBrewLogField(log, 'rating')).toBe(false)
      expect(hasUserReportedBrewLogField(log, 'taste')).toBe(false)
    }
  })

  it('rejects invalid current field values even when the source metadata is shaped correctly', () => {
    const invalidRating: BrewLog = {
      ...baseLog({ rating: 6, taste: 'balanced' }),
      provenance: {
        version: 1,
        fields: {
          rating: { kind: 'user_reported', capturedAtMs: 200_000 },
          taste: { kind: 'user_reported', capturedAtMs: 200_000 },
        },
      },
    }
    expect(hasUserReportedBrewLogField(invalidRating, 'rating')).toBe(false)
    expect(hasUserReportedBrewLogField(invalidRating, 'taste')).toBe(true)
  })

  it('rejects fractional ratings even when user-reported metadata is valid', () => {
    const fractionalRating: BrewLog = {
      ...baseLog({ rating: 2.5, taste: 'balanced' }),
      provenance: {
        version: 1,
        fields: {
          rating: { kind: 'user_reported', capturedAtMs: 200_000 },
          taste: { kind: 'user_reported', capturedAtMs: 200_000 },
        },
      },
    }

    expect(hasUserReportedBrewLogField(fractionalRating, 'rating')).toBe(false)
    expect(hasUserReportedBrewLogField(fractionalRating, 'taste')).toBe(true)
  })
})

it('compares only nonempty tasting notes with real user-report provenance', () => {
  const legacy = baseLog({ notes: 'Сладко и сушит' })
  expect(hasUserReportedBrewLogField(legacy, 'notes')).toBe(false)
  const confirmed: BrewLog = { ...legacy, provenance: { version: 1, fields: { notes: { kind: 'user_reported', capturedAtMs: 200_000 } } } }
  expect(hasUserReportedBrewLogField(confirmed, 'notes')).toBe(true)
  expect(hasUserReportedBrewLogField({ ...confirmed, notes: '  ' }, 'notes')).toBe(false)
})
