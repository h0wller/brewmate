import { describe, expect, it } from 'vitest'
import { formatRoute, parseRoute } from '../route'
import { parseAmount, waterProfilesFrom, mergeWaterProfiles, saveWaterProfiles } from './profiles'

const a = { id: 'a', name: 'Из фильтра' }
const b = { id: 'b', name: 'Своя смесь', gh: 0, tds: 15.5 }

describe('локальные профили воды', () => {
  it('открывает воду из лаборатории', () => {
    const route = { name: 'lab', tool: 'water' } as const
    expect(formatRoute(route)).toBe('#/lab/water')
    expect(parseRoute('#/lab/water')).toEqual(route)
  })
  it('различает пустое поле, ноль и десятичную запятую', () => {
    expect(parseAmount('  ')).toBeUndefined()
    expect(parseAmount('0')).toBe(0)
    expect(parseAmount(' 15,5 ')).toBe(15.5)
    expect(parseAmount('0.25')).toBe(0.25)
    for (const bad of ['-1', 'Infinity', '1,2.3', '0x10', '1 мг', '1e999']) expect(() => parseAmount(bad)).toThrow()
  })
  it('не выводит другие показатели из TDS', () => {
    const tds = { ...a, tds: 0 }
    expect(waterProfilesFrom({ waterProfiles: [tds] })).toStrictEqual([tds])
  })
  it('старая копия и повторный импорт не стирают изменения и не создают дубликатов', () => {
    expect(waterProfilesFrom({ recipes: [] })).toEqual([])
    expect(mergeWaterProfiles([a], [{ ...a, name: 'Старое' }, b])).toEqual([a,b])
    expect(mergeWaterProfiles([a,b], [a,b])).toEqual([a,b])
  })
  it('отклоняет повреждённые записи до записи', () => {
    for (const waterProfiles of [null, {}, [a,a], [{...a,gh:-1}], [{...a,alkalinity:null}], [{...a,name:' '}],
      [{...a,tds:'0'}], [{...a,source:1}], [null]]) expect(() => waterProfilesFrom({waterProfiles})).toThrow()
  })
  it('не затирает изменения другой вкладки', () => {
    const storage = { getItem: () => JSON.stringify([b]), setItem: () => { throw Error('write') } }
    expect(() => saveWaterProfiles([a], [], storage)).toThrow(/изменились/)
  })
})
