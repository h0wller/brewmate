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
      onMakeRecipe={() => undefined} onOpenGrinder={() => undefined}
      onOpenGrindHelp={() => undefined} onOpenAI={() => undefined}
    />)
    expect(html).toContain('Подсказка без фото:')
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
