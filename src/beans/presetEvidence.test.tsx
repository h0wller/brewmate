import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { BeanView } from '../BeanView'
import { recipeAdvice } from '../companion/scenarios/recipeFromBean'
import type { BeanProfile } from '../types'
import { recommend, recipeFromBean } from './engine'
import type { MethodKey } from './engine'

const bean: BeanProfile = { id: 'preset-qa', name: 'QA', roastLevel: 'medium', createdAt: 1 }
const cases: [MethodKey, string][] = [
  ['v60', 'Hario UK'],
  ['drip', 'конкретной капельной кофеварки'],
  ['moccamaster', 'предсмачивание — эксперимент'],
  ['french', 'Bodum'],
  ['aero', 'AeroPress'],
  ['cupping', 'SCA 102-2024'],
]
const sourceLinks: Partial<Record<MethodKey, string>> = {
  v60: 'https://www.hario.co.uk/blogs/news/how-to-brew-coffee-with-hario-v60-coffee-dripper',
  moccamaster: 'https://us.moccamaster.com/blogs/blog/how-to-make-a-perfect-cup-of-coffee-with-a-moccamaster',
  french: 'https://www.bodum.com/es/es/1928-913-2-chambord',
  aero: 'https://help.aeropress.com/en-US/whats-the-optimal-brewing-temperature-for-aeropress-coffee-makers-123212',
  cupping: 'https://static1.squarespace.com/static/69fdd798dd17f065f214726e/t/6a56754db5794c71f982106c/1784051021152/AW_SCA-102_Sample-Preparation_28.10.24_Secured.pdf',
}
const disclaimer = 'Стартовые параметры BrewMate — не измерение и не стандарт.'

describe('generic preset provenance', () => {
  it.each(cases)('BeanView %s discloses the source boundary', (method, boundary) => {
    const html = renderToStaticMarkup(<BeanView
      bean={bean} profile={{ calibration: {} }} history={[]}
      selection={{ beanId: bean.id, method, dose: 15, water: null }}
      onChange={() => undefined} onBack={() => undefined}
      onMakeRecipe={() => undefined} onRepeatSameLot={() => undefined} onOpenGrinder={() => undefined}
      onOpenGrindHelp={() => undefined} onOpenAI={() => undefined}
    />)
    expect(html).toContain('aria-label="Стартовый план"')
    expect(html).toContain(disclaimer)
    expect(html).toContain(boundary)
    expect(html).toContain('Поправки BrewMate по обжарке, возрасту и дозе — эвристики')
    const source = sourceLinks[method]
    if (source) expect(html).toContain('href="' + source + '"')
    else for (const url of Object.values(sourceLinks)) {
      // General principles already link to Moccamaster support, not these method-specific pages.
      expect(html).not.toContain('href="' + url + '"')
    }
  })

  it.each(cases)('Companion %s discloses the same boundary at every skill level', (method, boundary) => {
    for (const level of ['beginner', 'enthusiast', 'pro'] as const) {
      const answer = recipeAdvice(bean, method, 15, null, level)
      expect(answer).toContain(disclaimer)
      expect(answer).toContain(boundary)
      expect(answer).toContain('Поправки BrewMate по обжарке, возрасту и дозе — эвристики')
    }
  })
})

describe('F-233-01: Moccamaster combined ranges are app guidance, not one source', () => {
  const range = 'Стартовые диапазоны BrewMate:'
  const former = 'Источник: Moccamaster USA Support. Стартовый диапазон:'
  const boundaries = '16.7–18.2 г воды на 1 г кофе.'
  it('BeanView separates app ranges from a grind-size source', () => {
    const html = renderToStaticMarkup(<BeanView
      bean={bean} profile={{ calibration: {} }} history={[]}
      selection={{ beanId: bean.id, method: 'moccamaster', dose: 15, water: null }}
      onChange={() => undefined} onBack={() => undefined}
      onMakeRecipe={() => undefined} onRepeatSameLot={() => undefined} onOpenGrinder={() => undefined}
      onOpenGrindHelp={() => undefined} onOpenAI={() => undefined}
    />)
    expect(html).not.toContain(former)
    expect(html).toContain(range)
    expect(html).toContain(boundaries)
    expect(html).toContain('Moccamaster USA Support: качественный ориентир только по помолу')
    expect(html).toContain('Руководство Moccamaster по дозировке')
    expect(html).toContain('Can grind size make my coffee taste bitter or weak?')
    expect(html).toContain('Этот рецепт включает ручное предсмачивание.')
    expect(html).toContain('Вода предсмачивания входит в общий объём.')
    expect(html).toContain('Штатный цикл без ручного предсмачивания — отдельный план.')
  })
  it('Companion separates app ranges at every skill level', () => {
    for (const level of ['beginner', 'enthusiast', 'pro'] as const) {
      const answer = recipeAdvice(bean, 'moccamaster', 15, null, level)
      expect(answer).not.toContain(former)
      expect(answer).toContain(range)
      expect(answer).toContain(boundaries)
      expect(answer).toContain('Moccamaster USA Support: качественный ориентир только по помолу')
      expect(answer).toContain('55–60 г кофе на литр воды')
    }
  })
  it('preserves dose, grind and generated steps with the machine reference', () => {
    for (const [roastLevel, coarseness, temp] of [['light', 3.6, 94], ['medium', 4, 94], ['dark', 4.4, 94]] as const) {
      const rec = recommend({ ...bean, roastLevel }, 'moccamaster')
      expect(rec).toMatchObject({ coarseness, size: 'medium_coarse', ratio: 16.7, temp, bloom: 35 })
      const plan = recipeFromBean(bean, 'moccamaster', rec, { size: rec.size }, 15)
      expect(plan).toMatchObject({ doseG: 15, waterG: 251, tempC: temp })
      expect(plan.steps.map(({ duration, pourTo }) => [duration, pourTo])).toEqual([[30, 0], [35, 38], [30, 251], [240, 251]])
    }
  })
})

describe('Moccamaster automatic temperature is not a user-set variable', () => {
  it.each(['standard', 'manual-prewet'] as const)('keeps the machine reference independent of roast: %s', mode => {
    for (const roastLevel of ['light', 'dark'] as const) {
      const lot = { ...bean, roastLevel }
      const rec = recommend(lot, 'moccamaster', 'balanced', 55, mode)
      expect(rec.temp).toBe(94)
      expect(rec.tips.join(' ')).not.toMatch(/вода холоднее|горячее вода/)
      const answer=recipeAdvice(lot, 'moccamaster', 55, null, 'beginner', mode)
      expect(answer).toContain('Температуру штатного залива задаёт кофеварка')
      expect(answer).not.toContain('92–96 °C')
      expect(rec.tips.join(' ')).not.toContain('92–96 °C')
    }
  })
})
