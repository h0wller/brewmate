import { describe, expect, it } from 'vitest'
import { initialActualSetting, isApproximateSetting, parseActualSetting, settingAfterSizeChange } from './setting'
import { getGrinderScale, parseDialValue } from '../grinders/presets'

describe('настройка при смене целевого размера помола', () => {
  it('сохраняет введённую пользователем фактическую настройку', () => {
    expect(settingAfterSizeChange(18, 'user', 24)).toEqual({ setting: 18, source: 'user' })
  })

  it('сохраняет настройку из записи журнала', () => {
    expect(settingAfterSizeChange(18, 'log', 24)).toEqual({ setting: 18, source: 'log' })
  })

  it('заменяет калибровку настройкой для нового размера', () => {
    expect(settingAfterSizeChange(18, 'calibration', 24)).toEqual({ setting: 24, source: 'calibration' })
  })

  it('сбрасывает калибровку старого размера, если для нового её нет', () => {
    expect(settingAfterSizeChange(18, 'calibration', null)).toEqual({ setting: null, source: 'none' })
  })

  it('не сохраняет старую настройку после перехода в состояние без калибровки', () => {
    expect(settingAfterSizeChange(null, 'none', null)).toEqual({ setting: null, source: 'none' })
  })

  it('подхватывает калибровку, если она есть для выбранного размера', () => {
    expect(settingAfterSizeChange(null, 'none', 24)).toEqual({ setting: 24, source: 'calibration' })
  })
})

describe('actual numeric setting and source', () => {
  const ordinary = getGrinderScale('comandante-c40')
  const structured = getGrinderScale('1zpresso-zp6')
  it.each(['  ~ 24 кл.', '  ≈ 24 кл.'])('does not turn reference %s into a current setting or source', ref => {
    expect(isApproximateSetting(ref)).toBe(true)
    expect(parseActualSetting(ref, ordinary)).toBeNull()
    expect(initialActualSetting(ref, ref, ordinary)).toEqual({ setting: null, source: 'none' })
    expect(initialActualSetting(ref, '24,5', ordinary)).toEqual({ setting: 24.5, source: 'calibration' })
    expect(initialActualSetting('22,5', ref, ordinary)).toEqual({ setting: 22.5, source: 'log' })
  })
  it('keeps the structured setting unknown on a scale with no CoffeeOS dialect', () => {
    for (const value of ['1-4-5', '1.4.5', '1-6']) {
      expect(parseActualSetting(value, ordinary)).toBeNull()
      expect(parseActualSetting(value)).toBeNull()
    }
    expect(initialActualSetting('1-4-5', undefined, ordinary)).toEqual({ setting: null, source: 'none' })
    expect(parseActualSetting('1-4-5', structured)).toBe(135)
    expect(initialActualSetting('1-4-5', '55', structured)).toEqual({ setting: 135, source: 'log' })
    expect(initialActualSetting(undefined, '1-4-5', structured)).toEqual({ setting: 135, source: 'calibration' })
  })
  it('preserves ordinary decimal/manual settings and separate reference conversion', () => {
    for (const value of ['24,5', '24.5', 'Comandante 24,5 клика']) expect(parseActualSetting(value, ordinary)).toBe(24.5)
    expect(parseActualSetting('55 кл. (0-5-5)', structured)).toBe(55)
    expect(parseDialValue('~ 24 кл.', ordinary)).toBe(24)
    expect(parseDialValue('≈ 1-4-5', structured)).toBe(135)
  })
})

describe('unambiguous actual measurements', () => {
  const c40 = getGrinderScale('comandante-c40')
  const jx = getGrinderScale('1zpresso-jx-pro')
  const zp6 = getGrinderScale('1zpresso-zp6')
  it('does not confuse model digits with the explicit setting', () => {
    expect(parseActualSetting('Comandante C40 24 клика', c40)).toBe(24)
    expect(parseActualSetting('1Zpresso JX-Pro 72 клика', jx)).toBe(72)
    expect(parseActualSetting('Comandante 24,5 клика', c40)).toBe(24.5)
  })
  it.each(['1Zpresso JX-Pro 72', 'Comandante C40', 'не 24 клика', '24 клика 25 кликов', '24 клика 25', '1-4-5-6', '1 - 4 - 5 клика'])('leaves ambiguous text %s unknown', (value) => {
    expect(parseActualSetting(value, jx)).toBeNull()
    expect(initialActualSetting(value, undefined, jx)).toEqual({ setting: null, source: 'none' })
  })
  it('checks unit/scale compatibility and redundant dial annotation', () => {
    expect(parseActualSetting('24 дел.', c40)).toBeNull()
    expect(parseActualSetting('Comandante C40 24 клика', jx)).toBeNull()
    expect(parseActualSetting('55 кл. (0-5-5)', zp6)).toBe(55)
    expect(parseActualSetting('55 кл. (0-5-6)', zp6)).toBeNull()
    expect(parseActualSetting('1-4-5', zp6)).toBe(135)
    expect(parseActualSetting('24,5', c40)).toBe(24.5)
  })
})

describe('physical dial bounds', () => {
  const c3 = getGrinderScale('timemore-c3')
  const esp = getGrinderScale('timemore-c3-esp')
  it('does not turn a foreign or out-of-range dial reading into an actual setting', () => {
    for (const [value, scale] of [['1-4-5', c3], ['1-13', c3], ['1-4-9', esp], ['1-10-0', esp], ['1-30', esp]] as const) {
      expect(parseActualSetting(value, scale)).toBeNull()
      expect(initialActualSetting(value, undefined, scale)).toEqual({setting:null,source:'none'})
    }
  })
  it('retains valid readings on their own dial', () => {
    expect(parseActualSetting('1-11', c3)).toBe(23)
    expect(parseActualSetting('1-4-5', getGrinderScale('1zpresso-zp6'))).toBe(135)
    expect(parseActualSetting('1-4-2', esp)).toBe(44)
    expect(parseActualSetting('1-29', esp)).toBe(59)
  })
})
