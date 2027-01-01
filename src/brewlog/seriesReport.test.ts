import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrewLog } from '../types'
import type { CupSeries } from './series'
import { cupFacts, NOT_MEASURED, reportDate, seriesConclusion } from './seriesReport'

const log = (id: string, patch: Partial<BrewLog> = {}): BrewLog => ({
  id, title: id, method: 'v60', doseG: 15, waterG: 240, tempC: 93, durationS: 0, steps: [],
  startedAt: 1, createdAt: 1, ...patch,
})
const data = new Map<string, string>()
beforeEach(() => {
  data.clear()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
  })
})
afterEach(() => vi.unstubAllGlobals())

// repeats/size per variant; the candidate is a cup of the variant named by `lead`
function series(shape: [number, number][], lead?: number, extra: Partial<CupSeries> = {}): CupSeries {
  const groups = shape.map(([repeats, size], g) => ({
    value: `v${g}`, repeats,
    cups: Array.from({ length: size }, (_, i) => ({ log: log(`${g}-${i}`), decision: i < repeats ? 'Повторить' as const : 'Доработать' as const })),
  }))
  return { root: log('root'), groups, excluded: [], candidate: lead === undefined ? undefined : groups[lead].cups[0].log, ...extra }
}

describe('printed conclusion', () => {
  it.each<[string, CupSeries]>([
    ['no comparable cups', series([])],
    ['one variant', series([[3, 3]], 0)],
    ['a single-cup variant', series([[0, 1], [3, 3]], 1)],
    ['count and share disagree', series([[2, 20], [2, 2]], undefined, { choices: [] })],
    ['a tie', series([[2, 2], [2, 2]])],
    ['no repeats', series([[0, 2], [0, 2]])],
    ['one repeat', series([[0, 2], [1, 2]], 1)],
  ])('names no preference for %s', (_, input) => {
    expect(seriesConclusion(input).preferred).toBeUndefined()
  })

  it('names a preference only with two cups per variant and two repeats', () => {
    expect(seriesConclusion(series([[0, 2], [2, 3]], 1))).toEqual({
      preferred: 'v1', text: '«Повторить» отмечено в 2 из 3 чашек этого варианта.',
    })
  })
})

describe('cup facts', () => {
  it('says what is missing instead of putting a zero', () => {
    const facts = cupFacts(log('a'))
    expect(facts).toMatchObject({
      time: NOT_MEASURED, mass: NOT_MEASURED, measurements: [],
      rating: 'не оценено', taste: 'не оценено', decision: 'нет вердикта',
    })
    expect(JSON.stringify(facts)).not.toMatch(/\b0\b/)
  })

  it('does not present unattested ratings or a weight of unknown origin as facts', () => {
    const facts = cupFacts(log('a', { rating: 5, taste: 'balanced', finalG: 230, durationS: 185 }))
    expect(facts).toMatchObject({
      time: '3:05', mass: '230 г · источник не подтверждён',
      rating: 'не учтено: источник не подтверждён', taste: 'не учтено: источник не подтверждён',
    })
  })

  const anchor = { createdAt: 1, startedAt: 1 }
  const measured = (extra: object) => ({
    version: 1, selectedReadingIndex: 0,
    readings: [{ tdsPercent: 1.4, source: 'manual', instrument: 'other-refractometer', recordedAtMs: 1 }], ...extra,
  })
  const store = (...measurements: unknown[]) => {
    data.set('brewmate.logs.v1', JSON.stringify([log('a')]))
    data.set('brewmate.extraction-records.v1', JSON.stringify(measurements.map((measurement, i) => ({ version: 1, id: `m${i}`, logId: 'a', cupAnchor: anchor, measurement }))))
  }

  it('shows a saved TDS reading and calculates EY only with both masses', () => {
    store(measured({}))
    expect(cupFacts(log('a')).measurements).toEqual([{ tds: '1,4 % · введено вручную', dryDose: 'не записано', beverageMass: 'не записано', ey: 'не рассчитан' }])
    const mass = (grams: number) => ({ grams, source: 'user_reported', recordedAtMs: 1 })
    store(measured({ actualDryDose: mass(15), beverageMass: mass(225) }), measured({ readings:[{tdsPercent:1.9,source:'manual',instrument:'other-refractometer',recordedAtMs:2}] }))
    expect(cupFacts(log('a')).measurements).toEqual([
      { tds: '1,4 % · введено вручную', dryDose: '15 г · со слов пользователя', beverageMass: '225 г · со слов пользователя', ey: '21 % · расчёт' },
      { tds: '1,9 % · введено вручную', dryDose: 'не записано', beverageMass: 'не записано', ey: 'не рассчитан' },
    ])
  })

  it('lists mass-only facts without claiming that an absent TDS was never measured',()=>{
    const mass = (grams:number)=>({grams,source:'user_reported',recordedAtMs:1})
    store({version:2,actualDryDose:mass(14),beverageMass:mass(220)},measured({}))
    expect(cupFacts(log('a')).measurements).toEqual([
      {tds:'не записан',dryDose:'14 г · со слов пользователя',beverageMass:'220 г · со слов пользователя',ey:'не рассчитан'},
      {tds:'1,4 % · введено вручную',dryDose:'не записано',beverageMass:'не записано',ey:'не рассчитан'},
    ])
  })

  it('distinguishes unreadable measurements from absent ones', () => {
    data.set('brewmate.extraction-records.v1', '{broken')
    expect(cupFacts(log('a')).measurements[0].tds).toBe('не прочитано')
  })
})

it.each([0, NaN, Infinity, 1e99, undefined, 'yesterday'])('does not print an invalid date: %s', value => {
  expect(reportDate(value)).toBe('без даты')
})

it('never names preference when negative and repeat votes conflict',()=>{
  const input=series([[0,2],[2,4]],undefined,{mixedVotes:true,choices:[]})
  expect(seriesConclusion(input)).toMatchObject({text:expect.stringContaining('противоречивы')})
  expect(seriesConclusion(input).preferred).toBeUndefined()
})
