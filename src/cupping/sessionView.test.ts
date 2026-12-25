import { describe, expect, it } from 'vitest'
import type { CuppingLot } from '../types'
import { COE_ATTRS, QUALITY_ATTRS, emptyLot, scoreFor } from './sca'
import { bestValues, FORM_SPEC, isPristineLot, lotProgress, lotTabState, openingStep, rankLots, type SessionStep } from './sessionView'

const rated = (form: 'sca' | 'coe', value: number): CuppingLot => {
  const lot = emptyLot('Лот')
  for (const attribute of form === 'sca' ? QUALITY_ATTRS : COE_ATTRS) lot.quality[attribute.key] = value
  for (const key of ['sweetness', 'uniformity', 'clean'] as const) lot.cups[key] = Array(5).fill(true)
  lot.defectsReviewed = true
  return lot
}
const partial = (): CuppingLot => {
  const lot = emptyLot('Лот')
  lot.quality.aroma = 8
  lot.quality.flavor = 7.5
  lot.quality.acidity = 8
  lot.cups.sweetness = [true, false, null, null, null]
  lot.cups.uniformity = [true, true, true, true, true]
  lot.cups.clean = [true, true, true, null, null]
  return lot
}

describe('FORM_SPEC', () => {
  it('states the same bounds the editor and the score use', () => {
    expect(FORM_SPEC.sca).toMatchObject({ min: 6, max: 10, step: 0.25, maxQuality: 70, maxCups: 30 })
    expect(FORM_SPEC.coe).toMatchObject({ min: 0, max: 10, step: 0.5, maxQuality: 90, maxCups: 10 })
    expect(FORM_SPEC.sca.cupAttrs.map(c => c.key)).toEqual(['sweetness', 'uniformity', 'clean'])
    expect(FORM_SPEC.coe.cupAttrs.map(c => c.key)).toEqual(['uniformity'])
  })

  it('matches what sca.ts awards a fully rated lot without defects', () => {
    for (const form of ['sca', 'coe'] as const) {
      const score = scoreFor(form, rated(form, 10))
      expect(score.status).toBe('complete')
      expect(score.quality).toBe(FORM_SPEC[form].maxQuality)
      expect(score.cups).toBe(FORM_SPEC[form].maxCups)
      expect(score.qualityRequired).toBe(FORM_SPEC[form].attrs.length)
      expect(score.cupsRequired).toBe(FORM_SPEC[form].cupAttrs.length * 5)
    }
  })
})

describe('isPristineLot', () => {
  it('is true only for a lot nobody has touched', () => {
    expect(isPristineLot(emptyLot('Лот 1'))).toBe(true)
    expect(isPristineLot({ ...emptyLot('Лот 1'), notes: '  ' })).toBe(true)
  })

  it('turns false on the first rating, cup, defect, review or note', () => {
    const base = emptyLot('Лот 1')
    expect(isPristineLot({ ...base, quality: { ...base.quality, aroma: 0 } })).toBe(false)
    expect(isPristineLot({ ...base, cups: { ...base.cups, clean: [null, false, null, null, null] } })).toBe(false)
    expect(isPristineLot({ ...base, defects: [{ id: 'd', type: 'taint', intensity: 1, cups: 1 }] })).toBe(false)
    expect(isPristineLot({ ...base, defectsReviewed: true })).toBe(false)
    expect(isPristineLot({ ...base, notes: 'заметка' })).toBe(false)
    // A session saved before unrated values existed carries defaults, not blanks.
    const legacy = { ...base, assessmentVersion: undefined, quality: { aroma: 7 } }
    expect(isPristineLot(legacy)).toBe(false)
  })
})

describe('openingStep', () => {
  it('starts with lot names only while every lot is untouched', () => {
    expect(openingStep([emptyLot('a'), emptyLot('b')], 'sca')).toBe<SessionStep>('lots')
  })
  it('continues scoring as soon as anything is filled, or needs review', () => {
    expect(openingStep([partial(), emptyLot('b')], 'sca')).toBe<SessionStep>('scores')
    const legacy = { ...emptyLot('a'), assessmentVersion: undefined, quality: { aroma: 7 } }
    expect(openingStep([legacy], 'sca')).toBe<SessionStep>('scores')
  })
  it('opens on the result once every lot is complete', () => {
    expect(openingStep([rated('sca', 8), rated('sca', 9)], 'sca')).toBe<SessionStep>('result')
    expect(openingStep([rated('sca', 8), emptyLot('b')], 'sca')).toBe<SessionStep>('scores')
    expect(openingStep([], 'sca')).toBe<SessionStep>('scores')
  })
})

describe('lotProgress and lotTabState', () => {
  it('reads as a short list of what is left', () => {
    expect(lotProgress(scoreFor('sca', emptyLot('a')))).toBe('не начат')
    expect(lotProgress(scoreFor('sca', partial()))).toBe('оценки 3/7 · чашки 10/15 · дефекты не проверены')
    expect(lotProgress(scoreFor('sca', { ...partial(), defectsReviewed: true }))).toBe('оценки 3/7 · чашки 10/15')
    expect(lotProgress(scoreFor('sca', rated('sca', 8)))).toBe('оценён полностью')
    const legacy = { ...emptyLot('a'), assessmentVersion: undefined, quality: { aroma: 7 } }
    expect(lotProgress(scoreFor('sca', legacy))).toBe('нужна проверка старой оценки')
  })
  it('shows a result or the rated share on a lot tab', () => {
    expect(lotTabState(scoreFor('sca', rated('sca', 8)))).toBe('86')
    expect(lotTabState(scoreFor('sca', partial()))).toBe('3/7')
    expect(lotTabState(scoreFor('sca', emptyLot('a')))).toBe('0/7')
    expect(lotTabState(scoreFor('coe', rated('coe', 8.5)))).toBe('86,5')
  })
})

describe('rankLots and bestValues', () => {
  it('puts complete lots first, best on top, and keeps tasting order for the rest', () => {
    const lots = [partial(), rated('sca', 8), emptyLot('c'), rated('sca', 9)]
    const ranked = rankLots(lots, 'sca')
    expect(ranked.map(row => row.index)).toEqual([3, 1, 0, 2])
    expect(ranked[0].score.total).toBe(93)
    expect(ranked.slice(2).every(row => row.score.status !== 'complete')).toBe(true)
  })

  it('singles out a leading value only when at least two lots are rated and differ', () => {
    const a = emptyLot('a'), b = emptyLot('b'), c = emptyLot('c')
    a.quality.aroma = 8; b.quality.aroma = 8.5
    expect(bestValues([a, b], QUALITY_ATTRS).aroma).toBe(8.5)
    expect(bestValues([a], QUALITY_ATTRS).aroma).toBeNull()
    c.quality.aroma = 8
    expect(bestValues([a, c], QUALITY_ATTRS).aroma).toBeNull()
    expect(bestValues([a, b], QUALITY_ATTRS).flavor).toBeNull()
  })
})
