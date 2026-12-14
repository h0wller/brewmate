import { describe, expect, it } from 'vitest'
import { coeScore, confirmLegacyLot, defectPoints, emptyLot, q, scaScore, scoreFor } from './sca'
import type { CuppingLot } from '../types'

const ratedLot = (name = 'A'): CuppingLot => {
  const lot = emptyLot(name)
  lot.defectsReviewed = true
  lot.quality = {
    aroma: 7, flavor: 7, aftertaste: 7, acidity: 7, body: 7,
    balance: 7, overall: 7, clean: 7, sweet: 7, mouthfeel: 7,
  }
  lot.cups = {
    sweetness: Array(5).fill(true),
    uniformity: Array(5).fill(true),
    clean: Array(5).fill(true),
  }
  return lot
}

describe('каппинг', () => {
  it('новый пустой лот SCA не имеет оценки или положительных cup checks по умолчанию', () => {
    const lot = emptyLot('A')
    const score = scoreFor('sca', lot)

    expect(lot.quality.aroma).toBeNull()
    expect(lot.cups.clean).toEqual([null, null, null, null, null])
    expect(score).toMatchObject({ status: 'incomplete', quality: null, cups: null, defects: 0, defectsReviewed: false, total: null })
  })

  it('новый пустой лот CoE не имеет оценки', () => {
    expect(scoreFor('coe', emptyLot('A'))).toMatchObject({ status: 'incomplete', total: null })
  })

  it('завершённый лот SCA сохраняет прежнюю формулу: 7 атрибутов по 7 + 30 за чашки = 79', () => {
    expect(scaScore(ratedLot())).toMatchObject({ quality: 49, cups: 30, defects: 0, total: 79, status: 'complete' })
  })

  it('завершённый лот CoE сохраняет текущую локальную формулу: 9 атрибутов по 7 + 10 за однородность = 73', () => {
    expect(coeScore(ratedLot())).toMatchObject({ quality: 63, cups: 10, defects: 0, total: 73, status: 'complete' })
  })

  // These are fixtures for BrewMate's existing model, not claims of standards compliance.
  it.each([
    { form: 'sca', lower: 6, upper: 10, minimum: 42, maximum: 100 },
    { form: 'coe', lower: 0, upper: 10, minimum: 0, maximum: 100 },
  ] as const)('pins $form boundaries without changing saved input', ({ form, lower, upper, minimum, maximum }) => {
    const lot = ratedLot()
    for (const key of Object.keys(lot.quality)) lot.quality[key] = lower
    for (const row of Object.values(lot.cups)) row.fill(false)
    const raw = JSON.stringify(lot)
    expect(scoreFor(form, lot)).toMatchObject({ status: 'complete', total: minimum })
    expect(JSON.stringify(lot)).toBe(raw)
    for (const key of Object.keys(lot.quality)) lot.quality[key] = upper
    for (const row of Object.values(lot.cups)) row.fill(true)
    expect(scoreFor(form, lot)).toMatchObject({ status: 'complete', total: maximum })
    lot.cups.uniformity[4] = null
    expect(scoreFor(form, lot)).toMatchObject({ status: 'incomplete', total: null })
  })

  it('непоставленный атрибут не получает 7 автоматически в новой версии', () => {
    const lot = ratedLot()
    lot.quality.body = null as unknown as number

    expect(scaScore(lot)).toMatchObject({ status: 'incomplete', quality: null, total: null })
  })

  it('неотмеченная чашка не считается чистой', () => {
    const lot = ratedLot()
    lot.cups.clean[0] = null as unknown as boolean

    expect(scaScore(lot)).toMatchObject({ status: 'incomplete', cups: null, total: null })
  })

  it('пустой список дефектов не означает, что раздел дефектов проверен', () => {
    const lot = ratedLot()
    lot.defectsReviewed = false

    expect(scaScore(lot)).toMatchObject({ status: 'incomplete', defectsReviewed: false, total: null })
  })

  it('чашка с явным fail снимает 2 балла после заполнения всех проверок', () => {
    const lot = ratedLot()
    lot.cups.sweetness[0] = false

    expect(scaScore(lot)).toMatchObject({ status: 'complete', quality: 49, cups: 28, total: 77 })
  })

  it('старый лот скрывает score до подтверждения просмотра legacy значений', () => {
    const lot = ratedLot() as CuppingLot & { assessmentVersion?: 2; legacyConfirmed?: boolean }
    delete lot.assessmentVersion
    delete lot.defectsReviewed

    expect(scoreFor('sca', lot)).toMatchObject({ status: 'legacy-review', total: null })

    const confirmed = confirmLegacyLot(lot)
    expect(confirmed.legacyConfirmed).toBe(true)
    expect(confirmed.defectsReviewed).toBe(true)
    expect(scoreFor('sca', confirmed)).toMatchObject({ status: 'complete', total: 79 })
  })

  it('повторное изменение раздела дефектов снимает подтверждение и скрывает legacy score', () => {
    const lot = ratedLot() as CuppingLot & { assessmentVersion?: 2; legacyConfirmed?: boolean }
    delete lot.assessmentVersion
    const confirmed = confirmLegacyLot(lot)
    confirmed.defectsReviewed = false

    expect(scoreFor('sca', confirmed)).toMatchObject({ status: 'incomplete', total: null, defectsReviewed: false })
  })

  it('подтверждение старого лота сохраняет введённые значения и материализует прежний fallback 7 для отсутствующего атрибута', () => {
    const lot = ratedLot() as CuppingLot & { assessmentVersion?: 2; legacyConfirmed?: boolean }
    delete lot.assessmentVersion
    lot.quality.body = undefined as unknown as number
    lot.quality.aroma = 8
    lot.cups.clean[0] = false

    const confirmed = confirmLegacyLot(lot)

    expect(confirmed.quality.aroma).toBe(8)
    expect(confirmed.quality.body).toBe(7)
    expect(confirmed.cups.clean[0]).toBe(false)
    expect(scoreFor('sca', confirmed)).toMatchObject({ status: 'complete', total: 78 })
  })

  it('дефекты: интенсивность × чашки × тип (текущая формула)', () => {
    expect(defectPoints({ id: 'd', type: 'taint', intensity: 2, cups: 3 })).toBe(6)
    expect(defectPoints({ id: 'd', type: 'fault', intensity: 2, cups: 3 })).toBe(12)
  })

  it('дефекты вычитаются из завершённого итога', () => {
    const lot = ratedLot()
    lot.defects = [{ id: 'd', type: 'fault', intensity: 2, cups: 3 }]
    const score = scaScore(lot)
    expect(score.defects).toBe(12)
    expect(score.total).toBe(67)
  })

  it('q форматирует баллы без лишних нулей', () => {
    expect(q(7)).toBe('7')
    expect(q(7.5)).toBe('7.5')
    expect(q(7.256)).toBe('7.26')
  })
})
