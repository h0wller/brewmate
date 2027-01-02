import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BrewLog } from '../types'
import { carryLogGrindSource } from './grindSource'
import { linkSource, saveDecision } from './cupDecision'
import { selectSeries } from './series'

const grinder = { id: 'comandante-c40', label: 'Дом', profileId: '01234567-1234-4321-8123-456789abcdef' }
const grind = { grinder, setting: '24 клика' }
const water = { name: 'Фильтр', gh: 0, alkalinity: 15, tds: 30 }
const base: BrewLog = {
  id: 'root', title: 'V60', method: 'v60', recipeId: 'r', startedAt: 1, createdAt: 1,
  beanId: 'lot', beanRoastDate: '2026-03-01', waterSnapshot: water, grind,
  doseG: 15, waterG: 240, tempC: 93, durationS: 150, steps: [{ duration: 150, pourTo: 240 }],
}
const data = new Map<string, string>()
beforeEach(() => {
  data.clear()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
  })
  saveDecision(base, null, 'Доработать')
})
afterEach(() => vi.unstubAllGlobals())

function trial(day: number, patch: Partial<BrewLog>, parent = base): BrewLog {
  const recipeId = 'plan' + day
  linkSource(recipeId, parent, parent === base ? 'trial' : 'repeat')
  const log = { ...base, id: 'cup' + day, recipeId, startedAt: day, createdAt: day, ...patch }
  saveDecision(log, null, 'Повторить')
  return log
}

it('counts explicit verdicts within the linked family from any entry without changing history', () => {
  const first = trial(2, { doseG: 15.8 })
  const repeat = trial(3, { doseG: 15.8 }, first)
  const unrated = trial(6, { doseG: 15.8, rating: 5 })
  data.delete('brewmate.decision.v1.' + JSON.stringify([unrated.id, unrated.createdAt]))
  const history = [unrated, trial(5, { waterSnapshot: undefined }), trial(4, { doseG: 15.8, tempC: 95 }),
    repeat, first, base, { ...base, id: 'unrelated' }]
  const before = structuredClone({ history, data })
  for (const log of history.slice(0, 6)) {
    const series = selectSeries(log, history)!
    expect(series.field).toBe('doseG')
    expect(series.groups).toMatchObject([
      { value: '15 г', repeats: 0, cups: [{ log: base, decision: 'Доработать' }] },
      { value: '15,8 г', repeats: 2, cups: [{ log: first }, { log: repeat }] },
    ])
    expect(series.excluded.map(x => x.reason)).toEqual(['Изменилась температура', 'Не указана вода', 'Нет вердикта'])
    expect(series.candidate).toBe(repeat)
  }
  expect({ history, data }).toEqual(before)
  saveDecision(unrated, null, 'Не повторять')
  expect(selectSeries(base, history)?.groups[1]).toMatchObject({ repeats: 2, cups: [{}, {}, { decision: 'Не повторять' }] })
})

it.each([
  { beanId: 'other' }, { beanId: undefined }, { beanRoastDate: undefined },
  { waterSnapshot: { ...water, name: 'Другой фильтр' } }, { waterSnapshot: { ...water, gh: undefined } },
  { waterSnapshot: { ...water, tds: 31 } }, { waterTdsBand: 'low' as const },
  { grind: { setting: '24 клика' } }, { grind: { grinder } },
  { grind: { ...grind, grinder: { ...grinder, profileId: '01234567-1234-4321-8123-456789abcdee' } } },
  { tempC: 0 }, { tempC: 94, doseG: 16 }, { waterG: 250 }, { steps: [{ duration: 140, pourTo: 240 }] },
])('does not pool incompatible or unknown plans %j', patch => {
  const series = selectSeries(base, [base, trial(2, patch)])!
  expect(series.excluded).toHaveLength(1)
  expect(series.candidate).toBeUndefined()
})

it('locks the axis to the first comparable change and abstains on tied counts', () => {
  const history = [trial(4, { tempC: 95 }), trial(3, { doseG: 16 }), trial(2, { tempC: 94 }), base]
  const series = selectSeries(base, history)!
  expect(series.field).toBe('tempC')
  expect(series.groups.map(x => x.value)).toEqual(['93 °C', '94 °C', '95 °C'])
  expect(series.excluded[0].log.doseG).toBe(16)
  expect(series.candidate).toBeUndefined()
})

it('groups equivalent settings on the same grinder', () => {
  const history = [base, trial(2, { grind: { grinder, setting: '25 кликов' } }),
    trial(3, { grind: { grinder, setting: '25   КЛИКОВ' } })]
  expect(selectSeries(base, history)).toMatchObject({ field: 'grind', groups: [{ repeats: 0 }, { repeats: 2 }] })
})

it('rejects cycles and ambiguous links and never assumes missing water is a match', () => {
  const next = trial(2, { waterSnapshot: undefined })
  expect(selectSeries(base, [{ ...base, waterSnapshot: undefined }, next])?.groups).toEqual([])
  expect(selectSeries(base, [base, next, base])).toBeUndefined()
  linkSource('r', next)
  expect(selectSeries(base, [base, next])).toBeUndefined()
})

it('does not combine a branch that crossed into a different bag', () => {
  const other = trial(2, { beanId: 'other' })
  const descendant = trial(3, { doseG: 15.8 }, other)
  const series = selectSeries(base, [base, other, descendant])!
  expect(series.excluded.map(x => x.log)).toEqual([other, descendant])
  expect(series.candidate).toBeUndefined()
})

it('does not count a malformed grind snapshot hidden by the journal projection', () => {
  const clean = trial(2, { doseG: 15.8 })
  const raw = { ...clean, grind: { ...grind, size: 'unknown' } } as unknown as BrewLog
  const projected = carryLogGrindSource(raw, clean)
  const series = selectSeries(base, [base, projected])!
  expect(series.excluded).toEqual([{ log: projected, reason: 'Проверьте запись помола' }])
  expect(series.candidate).toBeUndefined()
})

it('leaves 2 of 20 versus 1 of 1 to the barista when count and share disagree', () => {
  const history = [base]
  for (let day = 2; day <= 20; day++) {
    const cup = trial(day, {})
    if (day > 3) saveDecision(cup, 'Повторить', 'Доработать')
    history.push(cup)
  }
  history.push(trial(21, { doseG: 15.8 }))
  const series = selectSeries(base, history)!
  expect(series.groups.map(g => [g.repeats, g.cups.length])).toEqual([[2, 20], [1, 1]])
  expect(series.candidate).toBeUndefined()
  expect(series.choices?.map(choice => choice.log.id)).toEqual(['cup3', 'cup21'])
})

it('does not prefer a variant with as many explicit rejections as repeat votes', () => {
  const liked = trial(2,{doseG:14})
  const rejected = trial(3,{doseG:14})
  expect(saveDecision(rejected,'Повторить','Не повторять')).toBe(true)
  const result=selectSeries(base,[base,liked,rejected])!
  expect(result.candidate).toBeUndefined()
  expect(result.mixedVotes).toBe(true)
  expect(result.choices?.map(choice=>choice.log.id)).toEqual([liked.id])
})


it('groups numerical spelling equivalents without inventing a grind axis', () => {
  const profile={...grinder,id:'eureka-drogheria'}
  const root={...base,grind:{grinder:profile,setting:'6.1'}}
  const first=trial(2,{grind:{grinder:profile,setting:'6,10'}})
  const second=trial(3,{grind:{grinder:profile,setting:'6.2'}})
  const repeat=trial(4,{grind:{grinder:profile,setting:'6.20'}})
  expect(selectSeries(root,[root,first,second,repeat])).toMatchObject({field:'grind',groups:[{value:'6.1',repeats:1,cups:[{},{}]},{value:'6.2',repeats:2,cups:[{},{}]}]})
  expect(selectSeries(root,[root,first])?.field).toBeUndefined()
})

it.each([
  [{ gh: undefined }, 'Не указан GH воды'],
  [{ alkalinity: undefined }, 'Не указана щёлочность воды'],
  [{ tds: undefined }, 'Не указан TDS воды'],
  [{ gh: undefined, alkalinity: undefined }, 'Не указаны GH и щёлочность воды'],
  [{ gh: undefined, alkalinity: undefined, tds: undefined }, 'Не указаны GH, щёлочность и TDS воды'],
] as const)('names missing water fields without relaxing eligibility: %s', (patch, reason) => {
  const partial = { ...water, ...patch }
  const next = trial(2, { doseG: 16, waterSnapshot: partial })
  expect(selectSeries(base, [base, next])?.excluded).toEqual([{ log: next, reason }])
  const root = { ...base, waterSnapshot: partial }
  const series = selectSeries(root, [root, next])
  expect(series?.groups).toEqual([])
  expect(series?.excluded.map(item => item.reason)).toEqual([reason, 'Исходная чашка: ' + reason])
  expect(selectSeries(root, [root, next], undefined, 'report')?.excluded[0].reason)
    .toBe('Не хватает GH, щёлочности или TDS воды')
})

it('distinguishes a mass-based water profile from missing measurements', () => {
  const next = trial(2, { doseG: 16, waterSnapshot: { name: 'Смесь', unit: 'mass', ghMgKg: 60, alkalinityMgKg: 30 } })
  expect(selectSeries(base, [base, next])?.excluded).toEqual([
    { log: next, reason: 'Профиль в мг/кг не подходит для сравнения в мг/л' },
  ])
})
