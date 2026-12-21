import { describe, expect, it } from 'vitest'
import { checkView, compareChecks } from './compare'
import type { GrindCheck } from './store'
import { FLAG_TEXT } from './analyze'

const check = (p: Partial<GrindCheck> = {}): GrindCheck => ({
  id: 'a', at: 1, setting: 20, grinderId: 'c40', size: 'medium',
  d10: 400, d50: 600, d90: 900, n: 300,
  source: 'photo', calibrationFactor: 1, flags: [], taste: 'ok',
  ...p,
})

describe('представление замера', () => {
  it('фото — оптическая оценка, калибровка 1 считается записанной', () => {
    const v = checkView(check({}))
    expect(v).toMatchObject({
      method: 'photo', methodLabel: 'по фото · оптическая оценка',
      measured: 'D50 по фото ≈ 600 мкм (оценка, не измерение)',
      setting: 20, grinderId: 'c40', size: 'medium', n: 300,
      flags: [], warnings: [], missing: [],
    })
  })

  it('сито — сырой D50 камеры и номинальный ориентир фракции', () => {
    const v = checkView(check({ source: 'sieve', setting: 22, sieveBracket: '600-900', rawD50: 810, d50: 735, calibrationFactor: 0.91 }))
    expect(v.method).toBe('sieve')
    expect(v.methodLabel).toBe('по ситам · номинальный ориентир')
    expect(v.measured).toBe('Сырой D50 камеры ≈ 810 мкм; номинал фракции 735 мкм (не измерение)')
  })

  it('сито без сырой оценки честно указывает пропуск', () => {
    const v = checkView(check({ source: 'sieve', sieveBracket: '600-900', rawD50: undefined, d50: 735 }))
    expect(v.measured).toBe('Сырой D50 камеры не записан; номинал фракции 735 мкм (не измерение)')
  })

  it('старая запись без source — способ не указан', () => {
    const v = checkView(check({ source: undefined }))
    expect(v.method).toBe('unknown')
    expect(v.methodLabel).toBe('старая запись · способ не указан')
    expect(v.measured).toBe('D50 ≈ 600 мкм (способ не указан, оценка)')
    expect(v.missing).toContain('Способ замера не указан (старая запись).')
  })

  it('flags undefined — не записано, [] — записано «флагов нет»', () => {
    const legacy = checkView(check({ flags: undefined }))
    expect(legacy.flags).toBeUndefined()
    expect(legacy.warnings).toEqual([])
    expect(legacy.missing).toContain('Качество снимка не записано (старая запись).')

    const recorded = checkView(check({ flags: [] }))
    expect(recorded.flags).toEqual([])
    expect(recorded.missing).not.toContain('Качество снимка не записано (старая запись).')
  })

  it('warnings — тексты известных флагов', () => {
    const v = checkView(check({ flags: ['clumps', 'few_particles'] }))
    expect(v.warnings).toEqual([FLAG_TEXT.clumps, FLAG_TEXT.few_particles])
  })

  it('missing перечисляет пропуски замера', () => {
    const v = checkView(check({ setting: undefined, grinderId: undefined, calibrationFactor: undefined, taste: undefined }))
    expect(v.missing).toEqual([
      'Настройка кофемолки не записана.',
      'Кофемолка не указана.',
      'Поправка калибровки не записана.',
      'Вкус не отмечен (необязательно).',
    ])
  })
})

describe('сравнение замеров', () => {
  it('фото+фото: дельта настройки и D50 по оптической оценке', () => {
    const cmp = compareChecks(check({ id: 'a', setting: 20, d50: 600 }), check({ id: 'b', setting: 24, d50: 750 }))
    expect(cmp.comparable).toBe(true)
    expect(cmp.incomparableReason).toBeUndefined()
    expect(cmp.settingChange).toEqual({ from: 20, to: 24, delta: 4 })
    expect(cmp.d50Change).toEqual({ from: 600, to: 750, delta: 150, basis: 'photo' })
    expect(cmp.notes[0]).toContain('наблюдение, а не доказанная причина')
  })

  it('повтор на той же настройке — это не проверка смены', () => {
    const cmp = compareChecks(check({ setting: 22 }), check({ setting: 22, d50: 640 }))
    expect(cmp.settingChange).toEqual({ from: 22, to: 22, delta: 0 })
    expect(cmp.notes).toContain('Настройка не менялась: это повтор на одной настройке, а не проверка смены.')
  })

  it('разные кофемолки — шкалы не сравниваются', () => {
    const cmp = compareChecks(check({ grinderId: 'c40' }), check({ grinderId: 'kmax' }))
    expect(cmp.settingChange).toBeUndefined()
    expect(cmp.notes).toContain('Разные кофемолки: настройки шкал напрямую не сравниваются.')
  })

  it('разные цели по крупности — это не повтор одного эксперимента', () => {
    const cmp = compareChecks(check({ size: 'medium' }), check({ size: 'medium_coarse' }))
    expect(cmp.comparable).toBe(true)
    expect(cmp.notes.some(n => n.includes('разные уровни крупности'))).toBe(true)
  })

  it('фото и сито — размеры не сравниваются', () => {
    const cmp = compareChecks(check({}), check({ source: 'sieve', sieveBracket: '600-900', rawD50: 800, d50: 735 }))
    expect(cmp.comparable).toBe(false)
    expect(cmp.d50Change).toBeUndefined()
    expect(cmp.incomparableReason).toBe('Способы разные (фото и ситы): размеры не сравниваются напрямую без подтверждённой калибровки.')
  })

  it('сито+сито одной фракции — сравнение сырых оценок камеры, не номиналов', () => {
    const cmp = compareChecks(
      check({ source: 'sieve', sieveBracket: '600-900', rawD50: 810, d50: 735 }),
      check({ source: 'sieve', sieveBracket: '600-900', rawD50: 760, d50: 735 }),
    )
    expect(cmp.comparable).toBe(true)
    expect(cmp.d50Change).toEqual({ from: 810, to: 760, delta: -50, basis: 'raw-sieve' })
  })

  it('разные ситовые фракции — номинальные ориентиры не сравниваются', () => {
    const cmp = compareChecks(
      check({ source: 'sieve', sieveBracket: '600-900', rawD50: 810, d50: 735 }),
      check({ source: 'sieve', sieveBracket: '900-1400', rawD50: 1100, d50: 1122 }),
    )
    expect(cmp.comparable).toBe(false)
    expect(cmp.d50Change).toBeUndefined()
    expect(cmp.incomparableReason).toBe('Разные ситовые фракции: номинальные ориентиры не сравниваются как измерение.')
  })

  it('сито+сито без сырой оценки — сравнивать нечего', () => {
    const cmp = compareChecks(
      check({ source: 'sieve', sieveBracket: '600-900', rawD50: 810, d50: 735 }),
      check({ source: 'sieve', sieveBracket: '600-900', rawD50: undefined, d50: 735 }),
    )
    expect(cmp.comparable).toBe(false)
    expect(cmp.incomparableReason).toContain('Нет сырой оптической оценки')
  })

  it('старая запись без способа — размеры не сравниваются', () => {
    const cmp = compareChecks(check({ source: undefined }), check({}))
    expect(cmp.comparable).toBe(false)
    expect(cmp.incomparableReason).toBe('Способ замера не указан (старая запись): размеры не сравниваются.')
  })

  it('объединённые пропуски без дублей', () => {
    const cmp = compareChecks(
      check({ setting: undefined, taste: undefined }),
      check({ grinderId: undefined, taste: undefined }),
    )
    expect(cmp.missing).toEqual([
      'Настройка кофемолки не записана.',
      'Вкус не отмечен (необязательно).',
      'Кофемолка не указана.',
    ])
    expect(new Set(cmp.missing).size).toBe(cmp.missing.length)
  })

  it('фото+фото с разной калибровкой — предупреждение, что часть разницы может быть из-за поправки', () => {
    const cmp = compareChecks(check({ calibrationFactor: 1 }), check({ d50: 650, calibrationFactor: 0.9 }))
    expect(cmp.d50Change).toEqual({ from: 600, to: 650, delta: 50, basis: 'photo' })
    expect(cmp.notes).toContain('Поправки калибровки различаются (×1.00 и ×0.90): часть разницы D50 может быть из-за калибровки, а не помола.')
  })

  it('без запрещённых формулировок про «идеальный» и «точный» помол', () => {
    const cmp = compareChecks(check({}), check({ setting: 24, d50: 750 }))
    const text = JSON.stringify(cmp)
    expect(text).not.toMatch(/идеальн/i)
    expect(text).not.toMatch(/точн/i)
  })
})
