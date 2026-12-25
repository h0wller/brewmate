import { describe, expect, it } from 'vitest'
import { formatRoute, parseRoute } from '../route'
import { loadWaterProfiles, parseAmount, waterProfilesFrom, mergeWaterProfiles, saveWaterProfiles, volumeMixDiffers, waterSnapshot, WATER_KEY } from './profiles'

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

describe('рецепт смеси в профиле воды', () => {
  const mix = {
    finalMl: 1000,
    // An explicit zero is kept, and an unknown base axis is absent, never zero.
    base: { gh: 0 },
    parts: [
      { name: 'Магний домашний', axis: 'gh' as const, concentration: 1000.14, ml: 40 },
      { name: 'Буфер', axis: 'alkalinity' as const, concentration: 500, ml: 25 },
    ],
  }
  const withMix = { ...a, gh: 40.01, alkalinity: 12.5, mix }

  it('переносит инструкцию без пересчёта и без превращения пропуска в ноль', () => {
    const [restored] = waterProfilesFrom({ waterProfiles: [withMix] })
    expect(restored.mix).toEqual(mix)
    expect(restored.mix?.base).toEqual({ gh: 0 })
    expect(restored.mix?.base).not.toHaveProperty('alkalinity')
    expect(restored.mix?.parts[1]).toEqual({ name: 'Буфер', axis: 'alkalinity', concentration: 500, ml: 25 })
  })

  it('flags only disagreement on a known shared volume axis and never rewrites the snapshot', () => {
    const known = { finalMl: 1000, base: { gh: 0, alkalinity: 0 },
      parts: [{ name: 'GH', axis: 'gh' as const, concentration: 1000, ml: 60 }] }
    const exact = { ...a, gh: 60, alkalinity: 0, mix: known }
    expect(volumeMixDiffers(exact)).toBe(false)
    expect(volumeMixDiffers({ ...exact, gh: 80 })).toBe(true)
    expect(volumeMixDiffers({ ...exact, alkalinity: 10 })).toBe(true)
    expect(volumeMixDiffers({ ...exact, gh: undefined })).toBe(false)
    expect(volumeMixDiffers({ ...exact, mix: { ...known, base: { gh: 0 } }, alkalinity: 99 })).toBe(false)
    expect(waterSnapshot(exact)?.mix).toEqual(known)
    expect(waterSnapshot({ ...exact, gh: 80 })?.mix).toBeUndefined()
    expect(exact).toMatchObject({ gh: 60, alkalinity: 0, mix: known })
  })

  it('оставляет старые профили без инструкции рабочими', () => {
    const [old] = waterProfilesFrom({ waterProfiles: [a] })
    expect(old).toEqual(a)
    expect(old).not.toHaveProperty('mix')
  })

  it('не переписывает сохранённую инструкцию при слиянии с копией того же id', () => {
    const stale = { ...withMix, mix: { ...mix, parts: [{ name: 'Старая', axis: 'gh' as const, concentration: 1, ml: 1 }] } }
    expect(mergeWaterProfiles([withMix], [stale])).toEqual([withMix])
  })

  it('keeps both stored profiles readable when one mix is damaged', () => {
    const good = { ...a, gh: 40, mix }
    const broken = { ...b, mix: { finalMl: 0, parts: [] } }
    const raw = JSON.stringify([good, broken])
    const storage = { getItem: (key: string) => key === WATER_KEY ? raw : null }
    // A damaged optional recipe must not hide the other profile or block the backup.
    expect(loadWaterProfiles(storage)).toEqual([good, b])
    expect(storage.getItem(WATER_KEY)).toBe(raw)
    // External import stays strict.
    expect(() => waterProfilesFrom({ waterProfiles: [broken] })).toThrow()
  })

  it.each([
    ['нулевой конечный объём', { ...mix, finalMl: 0 }],
    ['отрицательный конечный объём', { ...mix, finalMl: -10 }],
    ['пустой список доз', { ...mix, parts: [] }],
    ['доза без объёма', { ...mix, parts: [{ ...mix.parts[0], ml: 0 }] }],
    ['отрицательная концентрация', { ...mix, parts: [{ ...mix.parts[0], concentration: -1 }] }],
    ['сумма доз больше объёма', { ...mix, finalMl: 50 }],
    ['неизвестная ось', { ...mix, parts: [{ ...mix.parts[0], axis: 'tds' }] }],
    ['пустое имя бутылки', { ...mix, parts: [{ ...mix.parts[0], name: ' ' }] }],
    ['ноль как строка', { ...mix, base: { gh: '0' } }],
    ['null в основе', { ...mix, base: { gh: null } }],
    ['не массив доз', { ...mix, parts: {} }],
  ])('отклоняет повреждённую инструкцию: %s', (_label, broken) => {
    expect(() => waterProfilesFrom({ waterProfiles: [{ ...withMix, mix: broken }] })).toThrow()
  })
})

describe('снимок инструкции в рецепте и чашке', () => {
  const part = { name: 'Буфер', axis: 'alkalinity', concentration: 9.87654312, ml: 125 }
  const mix = { finalMl: 1000, base: { gh: 0, alkalinity: 0 }, parts: [part] }
  const composition = { name: 'Тестовая смесь', gh: 0, alkalinity: 1.23456789 }

  it('копирует только исходные поля смеси и не зависит от дальнейших правок', () => {
    const profile = { ...composition, tds: 0, id: 'private', source: 'private',
      mix: { ...mix, base: { ...mix.base }, parts: [{ ...part, bottleId: 'private' }] } }
    const snapshot = waterSnapshot(profile)
    profile.mix.base.gh = 7
    profile.mix.parts[0].ml = 1
    expect(snapshot).toStrictEqual({ ...composition, tds: 0, mix })
    expect(waterSnapshot(JSON.parse(JSON.stringify(snapshot)))).toStrictEqual(snapshot)
    expect(waterSnapshot(composition)).toStrictEqual(composition)
  })

  it('не подменяет неизвестный GH нулём', () => {
    const partial = { name: 'Буфер', alkalinity: composition.alkalinity, mix: { ...mix, base: { alkalinity: 0 } } }
    expect(waterSnapshot(partial)).toStrictEqual(partial)
    expect(waterSnapshot({ ...partial, gh: 0 })).not.toHaveProperty('mix')
  })

  it.each([
    { ...mix, finalMl: 0 }, { ...mix, parts: [null] },
    { ...mix, parts: [{ ...part, concentration: 11 }] },
    { ...mix, parts: [{ ...part, ml: 1001 }] },
  ])('не теряет состав из-за неполной либо противоречивой инструкции %j', damaged => {
    expect(waterSnapshot({ ...composition, mix: damaged })).toStrictEqual(composition)
  })
})
