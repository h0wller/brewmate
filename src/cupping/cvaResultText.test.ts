import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { affectiveScore, blankCva, type CvaDefect, type CvaRecord } from './cva'
import { affectiveGaps, cupReviewLine, descriptiveProgress, plural } from './cvaResultText'

const probe = (patch: Partial<CvaRecord> = {}): CvaRecord => ({ ...blankCva(), ...patch })

describe('plural', () => {
  it('picks the Russian form by the last digits', () => {
    const forms = ['оценка', 'оценки', 'оценок'] as const
    expect([1, 21, 31].map(n => plural(n, forms))).toEqual(['оценка', 'оценка', 'оценка'])
    expect([2, 3, 4, 22].map(n => plural(n, forms))).toEqual(['оценки', 'оценки', 'оценки', 'оценки'])
    expect([0, 5, 11, 12, 14, 20].map(n => plural(n, forms))).toEqual(['оценок', 'оценок', 'оценок', 'оценок', 'оценок', 'оценок'])
  })
})

describe('affectiveGaps', () => {
  it('lists nothing once the result can be computed', () => {
    const draft = probe({ quality: Array(8).fill(6), reviewed: true })
    expect(affectiveScore(draft)).not.toBeNull()
    expect(affectiveGaps(draft)).toEqual([])
  })

  it('names every blocker once, in the order a taster fixes it', () => {
    const draft = probe({
      quality: [6, 6, null, null, null, null, 7, null],
      uneven: [false, true, false, false, false],
      defective: [false, false, false, true, false],
      defect: '',
      reviewed: false,
    })
    expect(affectiveGaps(draft)).toEqual([
      '5 оценок качества',
      'подтверждение проверки чашек',
      'тип дефекта',
      'неоднородность дефектных чашек',
    ])
    expect(affectiveGaps(probe({ quality: [null, 6, 6, 6, 6, 6, 6, 6], reviewed: true }))).toEqual(['1 оценка качества'])
    expect(affectiveGaps(probe({ quality: [6, null, null, 6, 6, 6, 6, 6], reviewed: true }))).toEqual(['2 оценки качества'])
  })

  it('does not ask for unevenness when every cup shares one defect', () => {
    const draft = probe({ quality: Array(8).fill(6), uneven: Array(5).fill(false), defective: Array(5).fill(true), defect: 'phenolic', reviewed: true })
    expect(affectiveScore(draft)).not.toBeNull()
    expect(affectiveGaps(draft)).toEqual([])
  })

  it('agrees with affectiveScore for any well-shaped probe: no gaps exactly when there is a score', () => {
    const defects: CvaDefect[] = ['potato', 'mold', 'phenolic']
    const grade = fc.constantFrom<number | null>(null, 1, 2, 5, 8, 9)
    const record = fc.record({
      quality: fc.array(grade, { minLength: 8, maxLength: 8 }),
      uneven: fc.array(fc.boolean(), { minLength: 5, maxLength: 5 }),
      defective: fc.array(fc.boolean(), { minLength: 5, maxLength: 5 }),
      defect: fc.constantFrom<CvaDefect | ''>('', ...defects),
      reviewed: fc.boolean(),
    })
    fc.assert(fc.property(record, part => {
      const draft = probe(part)
      expect(affectiveGaps(draft).length === 0).toBe(affectiveScore(draft) !== null)
    }), { numRuns: 300 })
  })
})

describe('descriptiveProgress', () => {
  it('counts only rated intensity scales, including an explicit zero', () => {
    expect(descriptiveProgress(probe())).toBe('Заполнено 0 шкал из 7')
    expect(descriptiveProgress(probe({ intensity: [0, null, 3, null, 0, null, null] }))).toBe('Заполнено 3 шкалы из 7')
    expect(descriptiveProgress(probe({ intensity: Array(7).fill(0) }))).toBe('Заполнено 7 шкал из 7')
    expect(descriptiveProgress(probe({ intensity: [null, null, null, null, null, null, 15] }))).toBe('Заполнено 1 шкала из 7')
  })
})

describe('cupReviewLine', () => {
  it('stays silent until a cup is marked or the review is confirmed', () => {
    expect(cupReviewLine(probe())).toBeNull()
    expect(cupReviewLine(probe({ reviewed: true }))).toBe('Пять чашек проверены: одинаковые, без дефектов.')
  })

  it('names the marked cups and the missing confirmations', () => {
    const draft = probe({ uneven: [false, true, false, true, false], defective: [false, false, false, true, false] })
    expect(cupReviewLine(draft)).toBe('Чашки: отличаются — чашки 2, 4; с дефектом — чашка 4. Тип дефекта не указан. Проверка пяти чашек не подтверждена.')
    expect(cupReviewLine({ ...draft, defect: 'phenolic', reviewed: true }))
      .toBe('Чашки: отличаются — чашки 2, 4; с дефектом — чашка 4. Тип дефекта: фенольный. Проверка пяти чашек подтверждена.')
    expect(cupReviewLine(probe({ uneven: Array(5).fill(false), defective: [false, true, false, true, true] })))
      .toBe('Чашки: с дефектом — чашки 2, 4, 5. Тип дефекта не указан. Проверка пяти чашек не подтверждена.')
    expect(cupReviewLine(probe({ uneven: Array(5).fill(false), defective: [false, true, false, false, false] })))
      .toBe('Чашки: с дефектом — чашка 2. Тип дефекта не указан. Проверка пяти чашек не подтверждена.')
    expect(cupReviewLine(probe({ uneven: [false, false, true, false, false], defective: Array(5).fill(false) })))
      .toBe('Чашки: отличается — чашка 3. Проверка пяти чашек не подтверждена.')
  })
})
