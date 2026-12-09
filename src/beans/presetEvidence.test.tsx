import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { BeanView } from '../BeanView'
import { recipeAdvice } from '../companion/scenarios/recipeFromBean'
import type { BeanProfile } from '../types'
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
const disclaimer = 'Стартовые параметры BrewMate — не измерение и не стандарт.'

describe('generic preset provenance', () => {
  it.each(cases)('BeanView %s discloses the source boundary', (method, boundary) => {
    const html = renderToStaticMarkup(<BeanView
      bean={bean} profile={{ calibration: {} }} history={[]}
      selection={{ beanId: bean.id, method, dose: 15, water: null }}
      onChange={() => undefined} onBack={() => undefined}
      onMakeRecipe={() => undefined} onOpenGrinder={() => undefined}
      onOpenGrindHelp={() => undefined} onOpenAI={() => undefined}
    />)
    expect(html).toContain('Подсказка без фото:')
    expect(html).toContain(disclaimer)
    expect(html).toContain(boundary)
  })

  it.each(cases)('Companion %s discloses the same boundary at every skill level', (method, boundary) => {
    for (const level of ['beginner', 'enthusiast', 'pro'] as const) {
      const answer = recipeAdvice(bean, method, 15, null, level)
      expect(answer).toContain(disclaimer)
      expect(answer).toContain(boundary)
    }
  })
})
