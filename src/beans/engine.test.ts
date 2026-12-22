import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { METHODS, WATER_PROFILES, daysSince, levelFromAgtron, recipeFromBean, recommend } from './engine'
import type { MethodKey } from './engine'
import type { BeanProfile } from '../types'

const bean = (p: Partial<BeanProfile> = {}): BeanProfile => ({ id: 'b', name: 'test', createdAt: 0, ...p })

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 9, 22, 12))
})
afterEach(() => { vi.useRealTimers() })

describe('levelFromAgtron', () => {
  it('границы 70 и 55', () => {
    expect(levelFromAgtron(70)).toBe('light')
    expect(levelFromAgtron(69)).toBe('medium')
    expect(levelFromAgtron(55)).toBe('medium')
    expect(levelFromAgtron(54)).toBe('dark')
  })
})

describe('daysSince', () => {
  it('считает календарные дни', () => {
    expect(daysSince('2026-10-19')).toBe(3)
  })
  it('пустая, ошибочная и будущая даты не определяют возраст', () => {
    expect(daysSince(undefined)).toBeNull()
    expect(daysSince('не дата')).toBeNull()
    expect(daysSince('2026-12-01')).toBeNull()
    expect(daysSince('2026-02-29')).toBeNull()
    expect(daysSince('2026-10-22T00:00:00Z')).toBeNull()
  })
  it('с седьмого местного дня не удлиняет предсмачивание', () => {
    vi.setSystemTime(new Date(2026, 9, 22, 0, 5))
    expect(daysSince('2026-10-15')).toBe(7)
    expect(recommend(bean({ roastDate: '2026-10-15' }), 'v60').bloom).toBe(45)
  })
  it.each(['v60', 'drip'] as const)('не меняет план %s при будущей дате', method => {
    expect(recommend(bean({ roastDate: '2026-10-23' }), method)).toEqual(recommend(bean(), method))
  })
})

describe('water profile labels', () => {
  it('uses TDS buckets and does not label them as soft, hard or SCA-balanced water', () => {
    expect(WATER_PROFILES.soft.label).toContain('TDS')
    expect(WATER_PROFILES.balanced.label).toContain('TDS')
    expect(WATER_PROFILES.hard.label).toContain('TDS')
    expect(WATER_PROFILES.soft.label).not.toContain('Мягкая')
    expect(WATER_PROFILES.hard.label).not.toContain('Жёсткая')
    expect(WATER_PROFILES.balanced.label).not.toContain('SCA')
  })

  it('does not imply universal numeric TDS thresholds and explains meter-relative limits', () => {
    const copy = Object.values(WATER_PROFILES).map(profile => profile.sub).join(' ')
    expect(copy).not.toMatch(/\d/)
    expect(copy).toContain('одним и тем же прибором')
    expect(copy).toContain('жёсткость')
    expect(copy).toContain('щёлочность')
  })
})

describe('recommend', () => {
  it('средняя обжарка без дат — базовые значения V60 (средне-мелкий, без поправок)', () => {
    expect(recommend(bean(), 'v60')).toEqual({
      coarseness: 2, size: 'medium_fine', nudge: 0, temp: 93, ratio: 16, bloom: 45, tips: [],
    })
  })

  it('тёмная: крупнее и холоднее', () => {
    const r = recommend(bean({ roastLevel: 'dark' }), 'v60')
    expect([r.size, r.nudge, r.temp]).toEqual(['medium_fine', 1, 90])
    expect(r.tips).toHaveLength(1)
  })

  it('светлая: мельче и горячее', () => {
    const r = recommend(bean({ roastLevel: 'light' }), 'v60')
    expect([r.size, r.nudge, r.temp]).toEqual(['medium_fine', -1, 95])
  })

  it('натуральная обработка: чуть крупнее и прохладнее', () => {
    const r = recommend(bean({ process: 'natural' }), 'v60')
    expect([r.size, r.nudge, r.temp]).toEqual(['medium_fine', 0, 93])
  })

  it('поправки складываются: тёмная натуральная дотягивает до следующего уровня', () => {
    const r = recommend(bean({ roastLevel: 'dark', process: 'natural' }), 'v60')
    expect(r.size).toBe('medium_fine')
    expect(r.nudge).toBe(1)
  })

  it('свежее зерно (3 дня): дольше блюм без автоматического сдвига помола', () => {
    const r = recommend(bean({ roastDate: '2026-10-19' }), 'v60')
    expect(r.bloom).toBe(60)
    expect(r.nudge).toBe(0)
  })

  it('старое зерно (51 день): нет обязательного сдвига помола', () => {
    const r = recommend(bean({ roastDate: '2026-09-01' }), 'v60')
    expect(r.nudge).toBe(0)
    expect(r.tips.some(t => t.includes('51'))).toBe(true)
  })

  it('Moccamaster имеет отдельный базовый профиль', () => {
    const r = recommend(bean(), 'moccamaster')
    expect([r.size, r.temp, r.ratio]).toEqual(['medium_coarse', 94, 16.7])
    expect(r.coarseness).toBeGreaterThanOrEqual(3.6)
    expect(r.tips.some(t => t.includes('Moccamaster USA Support'))).toBe(true)
  })

  it('honey обработка даёт отдельную осторожную подсказку', () => {
    const r = recommend(bean({ process: 'honey' }), 'v60')
    expect(r.tips.some(t => t.includes('Honey'))).toBe(true)
  })

  it('другой метод берёт свой базовый уровень', () => {
    const r = recommend(bean({ roastLevel: 'dark' }), 'french')
    expect([r.size, r.nudge, r.temp, r.ratio]).toEqual(['coarse', 1, 92, 15])
  })

  it('анаэробная ферментация: помол крупнее и прохладнее', () => {
    const r = recommend(bean({ process: 'anaerobic' }), 'v60')
    expect(r.temp).toBe(93)
    expect(r.nudge).toBe(0)
    expect(r.tips.some(t => t.includes('Анаэробная'))).toBe(true)
  })

  it('TDS buckets не меняют рецепт без измерений GH и KH', () => {
    const baseline = recommend(bean(), 'v60', 'balanced')

    for (const profile of ['soft', 'hard'] as const) {
      const result = recommend(bean(), 'v60', profile)
      expect({ coarseness: result.coarseness, size: result.size, nudge: result.nudge, temp: result.temp, ratio: result.ratio })
        .toEqual({ coarseness: baseline.coarseness, size: baseline.size, nudge: baseline.nudge, temp: baseline.temp, ratio: baseline.ratio })
      expect(result.tips.join(' ')).toContain('TDS')
      expect(result.tips.join(' ')).toContain('GH')
      expect(result.tips.join(' ')).toContain('KH')
    }
  })

  it('крупная доза (>= 40 г): помол чуть крупнее', () => {
    const r = recommend(bean(), 'drip', 'balanced', 60)
    expect(r.tips.some(t => t.includes('Большая порция (60 г)'))).toBe(true)
  })

  it('крупность не выходит за шкалу', () => {
    const r = recommend(bean({ roastLevel: 'dark', process: 'natural', roastDate: '2026-10-21' }), 'french')
    expect(r.coarseness <= 6 && r.coarseness >= 0).toBe(true)
  })
})

describe('recipeFromBean', () => {
  const methods = Object.keys(METHODS) as MethodKey[]

  it('для любого метода и дозы шаги имеют длительность, вес не убывает и заканчивается общей водой', () => {
    for (const method of methods) for (const dose of [10, 15, 60]) {
      const rec = recommend(bean(), method, 'balanced', dose)
      const r = recipeFromBean(bean(), method, rec, { size: rec.size }, dose)
      expect(r.waterG).toBe(Math.round(dose * rec.ratio))
      let prev = 0
      for (const st of r.steps) {
        if (!(st.duration > 0)) throw new Error(`${method}: шаг «${st.note}» без длительности`)
        if (st.pourTo < prev) throw new Error(`${method}: вес убывает`)
        prev = st.pourTo
      }
      expect(r.steps.at(-1)?.pourTo).toBe(r.waterG)
    }
  })

  it('Moccamaster: промывка фильтра, предсмачивание и машинный цикл без двойного учёта воды', () => {
    const rec = recommend(bean(), 'moccamaster')
    const r = recipeFromBean(bean(), 'moccamaster', rec, { size: rec.size }, 15)
    expect(r.steps).toHaveLength(4)
    expect(r.steps[0].pourTo).toBe(0)
    expect(r.steps[1].pourTo).toBe(38)
    expect(r.steps[1].note).toContain('Предсмачивание')
    expect(r.steps[2].pourTo).toBe(r.waterG)
    expect(r.steps[2].note).toContain('Moccamaster')
    expect(r.steps[2].note).toContain('оставшуюся воду')
    expect(r.steps[3]).toMatchObject({ pourTo: r.waterG, duration: 240 })
    expect(r.steps[3].note).toContain('Запусти')
  })

  it('каппинг: настаивание 4 минуты, а не блюм в 0 секунд', () => {
    const rec = recommend(bean(), 'cupping')
    const r = recipeFromBean(bean(), 'cupping', rec, { size: rec.size })
    expect(r.steps[0].duration).toBe(240)
  })

  it('copies the explicitly selected water TDS band without changing recipe calculations', () => {
    const rec = recommend(bean(), 'v60', 'hard', 15)
    const recipe = recipeFromBean(bean(), 'v60', rec, { size: rec.size }, 15, 'high')
    expect(recipe.waterTdsBand).toBe('high')
    expect(recipe.waterG).toBe(240)
    expect(recipe.tempC).toBe(93)
  })

  it('does not infer a medium TDS band when the user made no selection', () => {
    const rec = recommend(bean(), 'v60')
    const recipe = recipeFromBean(bean(), 'v60', rec, { size: rec.size })
    expect(recipe.waterTdsBand).toBeUndefined()
  })
})

it('retains the mixed processing description without inventing numerical adjustments', () => {
  const input = { id: 'excelsa', name: 'Wonosalam', createdAt: 1, roastLevel: 'light' as const }
  const base = recommend(input, 'hario-switch', 'balanced', 12)
  const combined = recommend({ ...input, process: 'natural-anaerobic' }, 'hario-switch', 'balanced', 12)
  expect(combined).toMatchObject({ temp: base.temp, size: base.size, ratio: base.ratio, bloom: base.bloom })
  expect(combined.tips.join(' ')).toContain('Натуральная анаэробная')
})
