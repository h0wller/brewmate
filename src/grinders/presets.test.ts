import { sameGrinderProfile } from './grind'
import { describe, expect, it } from 'vitest'
import {
  allPresetSettings,
  coarsenessFromSetting,
  convertGrindSetting,
  formatCoffeeOS,
  getGrinderScale,
  GRINDER_PRESETS,
  parseDialValue,
  presetSettingByCoarseness,
  presetSettingForSize,
} from './presets'
import { factoryCalibration, grindFor, smartSettingFor, withGrinder, withRedClix, hasCalibration } from './profile'
import { CATALOG } from './catalog'
import type { GrinderProfile } from '../types'
import type { PhotoGrindProfile } from '../grind/store'

describe('presetSettingByCoarseness', () => {
  it('Comandante C40 точные клики и интерполяция', () => {
    // scale points: [7, 12, 24, 27, 30, 33, 38]
    expect(presetSettingByCoarseness('comandante-c40', 0)).toBe('7 кл.')
    expect(presetSettingByCoarseness('comandante-c40', 2)).toBe('24 кл.')
    expect(presetSettingByCoarseness('comandante-c40', 3)).toBe('27 кл.')
    // 2.5 -> 24 + 0.5 * (27 - 24) = 25.5 -> round 26
    expect(presetSettingByCoarseness('comandante-c40', 2.5)).toBe('26 кл.')
  })

  it('Red Clix удваивает клики Comandante', () => {
    expect(presetSettingByCoarseness('comandante-c40', 2, true)).toBe('48 кл.')
    expect(presetSettingByCoarseness('comandante-c40', 3, true)).toBe('54 кл.')
  })

  it('поддерживает шкалы с десятичными делениями (Fellow Ode Gen 2, Mahlkönig EK43)', () => {
    // fellow-ode-gen-2: [1.0, 2.0, 4.8, 6.0, 7.2, 9.0, 10.5]
    expect(presetSettingByCoarseness('fellow-ode-gen-2', 2)).toBe('4.8 дел.')
    expect(presetSettingByCoarseness('fellow-ode-gen-2', 3)).toBe('6 дел.')
  })

  it('нотация CoffeeOS добавляется для многооборотных моделей', () => {
    // timemore-c3: points: [7, 9, 15, 18, 21, 24, 28], dial: [12, 12] (12 кл/об, 12 цифр -> 1 кл/цифра)
    // 18 clicks -> 1 оборот, 6 кликов -> "18 кл. (1-6)"
    expect(presetSettingByCoarseness('timemore-c3', 3)).toBe('18 кл. (1-6)')
  })

  it('неизвестная модель возвращает undefined', () => {
    expect(presetSettingByCoarseness('unknown-grinder', 2)).toBeUndefined()
    expect(presetSettingByCoarseness(undefined, 2)).toBeUndefined()
  })
})

describe('getGrinderScale & aliases', () => {
  it('находит модель по псевдониму', () => {
    expect(getGrinderScale('timemore-c2')?.dialRange).toBe('0–36 кл.')
    expect(getGrinderScale('comandante-c40-mk4')?.unit).toBe('кл.')
  })
})

describe('presetSettingForSize & allPresetSettings', () => {
  it('находит базовый уровень крупности и заполняет пресеты', () => {
    expect(presetSettingForSize('comandante-c40', 'medium_fine')).toBe('24 кл.')
    const all = allPresetSettings('comandante-c40')
    expect(all.medium_fine).toBe('24 кл.')
    expect(all.fine).toBe('12 кл.')
  })
})

describe('coarsenessFromSetting', () => {
  it('определяет дробный coarseness по числу или строке', () => {
    expect(coarsenessFromSetting('comandante-c40', '24')).toBe(2)
    expect(coarsenessFromSetting('comandante-c40', 24)).toBe(2)
    expect(coarsenessFromSetting('comandante-c40', '48', true)).toBe(2)
  })
})

describe('formatCoffeeOS', () => {
  it('форматирует Оборот-Цифра-Клик для 1Zpresso (40 кл/об, 10 цифр)', () => {
    expect(formatCoffeeOS(145, [40, 10])).toBe('3-6-1')
  })
})

describe('convertGrindSetting', () => {
  it('конвертирует 24 клика Comandante C40 в Fellow Ode Gen 2', () => {
    // 24 кл. на C40 — это точно coarseness = 2 (medium_fine)
    // на Fellow Ode Gen 2 это 4.8 дел.
    const res = convertGrindSetting('comandante-c40', '24 кл.', 'fellow-ode-gen-2')
    expect(res).toBeDefined()
    expect(res?.targetSetting).toBe('4.8 дел.')
    expect(res?.size).toBe('medium_fine')
  })

  it('конвертирует обратно из Fellow Ode в Comandante C40', () => {
    const res = convertGrindSetting('fellow-ode-gen-2', '4.8', 'comandante-c40')
    expect(res?.targetSetting).toBe('24 кл.')
  })

  it('учитывает Red Clix при конвертации', () => {
    // 48 кл. на C40 с Red Clix — это то же самое, что 24 кл. без него
    const res = convertGrindSetting('comandante-c40', '48', 'fellow-ode-gen-2', true, false)
    expect(res?.targetSetting).toBe('4.8 дел.')
  })
})

describe('smartSettingFor', () => {
  it('приоритет у ручной калибровки пользователя над пресетом', () => {
    const profile: GrinderProfile = {
      grinder: { id: 'comandante-c40' },
      calibration: { medium_fine: '22 клика' },
    }
    expect(smartSettingFor(profile, 'medium_fine', 2.0)).toBe('22 клика')
    // неподтверждённые пресеты не выдаются как настройка готового рецепта
    expect(smartSettingFor(profile, 'medium', 3.0)).toBeUndefined()
    expect(smartSettingFor({ grinder: { id: 'comandante-c40' }, calibration: {} }, 'medium_coarse', 4)).toBeUndefined()
    expect(smartSettingFor({ grinder: { id: 'comandante-c40' }, calibration: factoryCalibration('comandante-c40') }, 'medium_coarse', 4)).toBeUndefined()
  })
})

describe('smartSettingFor: профиль по фото', () => {
  const photo: PhotoGrindProfile = {
    grinderId: 'comandante-c40', size: 'medium_fine', setting: 25,
    measuredSetting: 20, d50: 700, updatedAt: 10, checkId: 'check-1',
  }

  it('не подставляет старый фотоориентир вместо отсутствующей или приблизительной ручной настройки', () => {
    const profile: GrinderProfile = { grinder: { id: 'comandante-c40' }, calibration: {} }
    expect(smartSettingFor(profile, 'medium_fine', 2, [photo])).toBeUndefined()
    expect(smartSettingFor({ ...profile, calibration: { medium_fine: '≈ 24 кл.' } }, 'medium_fine', 2, [photo])).toBeUndefined()
  })

  it('не переносит настройку по фото модели на именованный профиль при показе и создании рецепта', () => {
    const grinder = { id: photo.grinderId, label: 'B', profileId: '01234567-1234-4321-8123-456789abcdef' }
    const profile = { grinder, calibration: {} }
    expect(smartSettingFor(profile, photo.size, 2, [photo])).toBeUndefined()
    expect(grindFor(profile, photo.size, 2, [photo])).toEqual({ grinder, size: photo.size })
    expect(smartSettingFor({ ...profile, calibration: { medium_fine: '21' } }, photo.size, 2, [photo])).toBe('21')
  })

  it('ручная настройка имеет приоритет над фото', () => {
    const profile: GrinderProfile = { grinder: { id: 'comandante-c40' }, calibration: { medium_fine: '22 клика' } }
    expect(smartSettingFor(profile, 'medium_fine', 2, [photo])).toBe('22 клика')
  })

  it('не использует профиль другой кофемолки или уровня и не подставляет заводской пресет', () => {
    const profile: GrinderProfile = { grinder: { id: 'comandante-c40' }, calibration: {} }
    expect(smartSettingFor(profile, 'medium_fine', 2, [{ ...photo, grinderId: 'timemore-c3' }])).toBeUndefined()
    expect(smartSettingFor(profile, 'medium', 3, [photo])).toBeUndefined()
    expect(smartSettingFor(profile, 'medium', 3)).toBeUndefined()
  })
})

describe('конвертер: числовой результат и разбор ввода', () => {
  it('возвращает число, а не только строку (кнопка «поменять» раньше склеивала цифры из «46 кл. (1-5-1)»)', () => {
    const res = convertGrindSetting('comandante-c40', '24', 'timemore-c3-esp')
    expect(res?.targetSetting.includes('(')).toBe(true)
    expect(typeof res?.targetValue).toBe('number')
    expect(res?.targetValue).toBe(46)
  })

  it('значение «поменять» возвращается обратно без потерь', () => {
    const a = convertGrindSetting('comandante-c40', '24', 'timemore-c3-esp')
    const b = convertGrindSetting('timemore-c3-esp', String(a?.targetValue), 'comandante-c40')
    expect(b?.targetSetting).toBe('24 кл.')
  })

  it('Red Clix учитывается в числовом результате', () => {
    expect(convertGrindSetting('fellow-ode-gen-2', '4.8', 'comandante-c40', false, true)?.targetValue).toBe(48)
  })

  it('does not truncate a compound dial on a model without one', () => {
    expect(convertGrindSetting('comandante-c40', '1-4-5', 'timemore-c3')).toBeUndefined()
  })

  it('«1.5» на кликовой шкале — дробь, а не оборот.цифра; «1-4-5» и «1.4.5» — формат CoffeeOS', () => {
    const scale = getGrinderScale('1zpresso-zp6')
    expect(parseDialValue('1.5', scale)).toBe(1.5)
    expect(parseDialValue('22.5', scale)).toBe(22.5)
    // zp6: 90 кл/об, 9 цифр → 10 кл. на цифру
    expect(parseDialValue('1-4-5', scale)).toBe(135)
    expect(parseDialValue('1.4.5', scale)).toBe(135)
    expect(parseDialValue('55 кл. (0-5-5)', scale)).toBe(55)
    expect(parseDialValue('≈ 24 кл.', scale)).toBe(24)
    expect(parseDialValue('≈ 1-4-5', scale)).toBe(135)
  })
})

describe('таблица пресетов: внутренняя согласованность', () => {
  const entries = Object.entries(GRINDER_PRESETS)
  const catalogIds = new Set(CATALOG.map(g => g.id))

  it('каждая модель есть в каталоге', () => {
    for (const [id] of entries) expect(catalogIds.has(id)).toBe(true)
  })

  it('точки не убывают по мере роста крупности', () => {
    for (const [id, s] of entries) {
      for (let i = 1; i < s.points.length; i++) {
        if (s.points[i] < s.points[i - 1]) throw new Error(`${id}: точка ${i} меньше предыдущей`)
      }
    }
  })

  it('точки не выходят за шкалу, указанную в dialRange (для однооборотных шкал вида «0–N»)', () => {
    for (const [id, s] of entries) {
      if (s.coffeeOsDial) continue // клики идут по нескольким оборотам — диапазон в тексте означает один оборот
      const m = s.dialRange?.match(/^\d+(?:\.\d+)?\s*[–-]\s*(\d+(?:\.\d+)?)/)
      if (!m) continue
      if (s.points[6] > Number(m[1])) throw new Error(`${id}: ${s.points[6]} > ${m[1]} (${s.dialRange})`)
    }
  })
})

describe('профиль: смена кофемолки и Red Clix', () => {
  it('смена модели сбрасывает настройки прежней кофемолки и Red Clix', () => {
    const p: GrinderProfile = {
      grinder: { id: 'comandante-c40' }, redClix: true, calibration: { medium_fine: '48 кл.' },
    }
    const next = withGrinder(p, 'timemore-c3', 'Timemore C3')
    expect(next.calibration).toEqual({})
    expect(next.redClix).toBeUndefined()
    expect(next.grinder?.id).toBe('timemore-c3')
  })

  it('повторный выбор той же модели ничего не сбрасывает', () => {
    const p: GrinderProfile = { grinder: { id: 'comandante-c40' }, calibration: { medium_fine: '22 кл.' } }
    expect(withGrinder(p, 'comandante-c40', 'Comandante C40').calibration).toEqual({ medium_fine: '22 кл.' })
    expect(hasCalibration(p)).toBe(true)
  })

  it('RedClix regenerates only canonical approximate factory table, not personal settings', () => {
    const factory: GrinderProfile = { grinder: { id: 'comandante-c40' }, calibration: factoryCalibration('comandante-c40') }
    const red = withRedClix(factory, true)
    expect(red.calibration.medium_fine).toBe('≈ 48 кл.')
    expect(withRedClix(red, false).calibration.medium_fine).toBe('≈ 24 кл.')

    const own: GrinderProfile = { grinder: { id: 'comandante-c40' }, calibration: { medium_fine: '22 кл.' } }
    expect(withRedClix(own, true)).toBe(own)
    expect(withRedClix(own, true).redClix).toBeUndefined()
  })
  it.each([false, true])('preserves exact active manual profile on mode change, old mode %s', redClix => {
    const p: GrinderProfile = { grinder: { id: 'comandante-c40', label: 'Дом', profileId: '01234567-1234-4321-8123-456789abcdef' },
      redClix, calibration: {medium: '24 клика', fine: '~ 19 кликов'} }
    const before = JSON.stringify(p)
    expect(withRedClix(p, !redClix)).toBe(p)
    expect(JSON.stringify(p)).toBe(before)
    expect(grindFor(p, 'medium').setting).toBe('24 клика')
    const empty = { ...p, calibration: {} }
    const next = withRedClix(empty, !redClix)
    expect(next).toMatchObject({redClix: !redClix, calibration: {}, grinder:{id:'comandante-c40', label:'Comandante C40'}})
    expect(next.grinder?.profileId).toBeUndefined()
    expect(grindFor(next, 'medium').setting).toBeUndefined()
    expect(withRedClix(next, !redClix)).toBe(next)
    expect(JSON.stringify(p)).toBe(before)
  })
  it('does not change unsupported grinder or custom approximate values', () => {
    const p: GrinderProfile = { grinder: {id:'timemore-c3', label:'Дом'}, calibration:{} }
    expect(withRedClix(p, true)).toBe(p)
    const approx: GrinderProfile={grinder:{id:'comandante-c40'}, calibration:{medium:'~ 24 кл.'}}
    expect(withRedClix(approx,true)).toBe(approx)
  })
})

describe('legacy approximation markers', () => {
  it.each(['  ~ 24 кл.', '  ≈ 24 кл.'])('does not promote approximate calibration %s', (setting) => {
    const profile: GrinderProfile = { grinder: { id: 'comandante-c40' }, calibration: { medium: setting } }
    expect(smartSettingFor(profile, 'medium')).toBeUndefined()
    expect(grindFor(profile, 'medium').setting).toBeUndefined()
    expect(profile.calibration.medium).toBe(setting)
  })
  it('preserves manual strings and canonical factory marker', () => {
    const profile: GrinderProfile = { grinder: { id: 'comandante-c40' }, calibration: { medium: '24,5 клика' } }
    expect(smartSettingFor(profile, 'medium')).toBe('24,5 клика')
    expect(factoryCalibration('comandante-c40').medium).toMatch(/^≈ /)
  })
})

describe('physical profile identity on grinder selection', () => {
  const id = 'comandante-c40'
  const profileId = '01234567-1234-4321-8123-456789abcdef'
  const profile: GrinderProfile = { grinder: { id, label: 'Дом', profileId }, calibration: { medium: '24' }, redClix: false }
  it('keeps confirmed profileId for the exact same personal model and label only', () => {
    const same = withGrinder(profile, id, 'Дом')
    expect(same).toEqual(profile)
    expect(sameGrinderProfile(profile.grinder, same.grinder)).toBe(true)
    for (const label of ['Дача', 'Comandante C40', ' Дом ']) expect(withGrinder(profile, id, label).grinder?.profileId).toBeUndefined()
    expect(withGrinder(profile, 'timemore-c3', 'Дом').grinder?.profileId).toBeUndefined()
    expect(withGrinder({ ...profile, grinder: { id, label: 'Comandante C40', profileId } }, id, 'Comandante C40').grinder?.profileId).toBeUndefined()
    expect(withGrinder({ ...profile, grinder: { id: 'custom', label: 'Дом', profileId } }, 'custom', 'Дом').grinder?.profileId).toBeUndefined()
  })
})

it('Drogheria has a manual dial, without a verified cross-model conversion', () => {
  expect(convertGrindSetting('comandante-c40', '24', 'eureka-drogheria')).toBeUndefined()
  expect(convertGrindSetting('eureka-drogheria', '5,8', 'comandante-c40')).toBeUndefined()
  expect(factoryCalibration('eureka-drogheria')).toEqual({})
})
