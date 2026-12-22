import { describe, expect, it } from 'vitest'
import { beanGlossary } from './glossary'
import { recommend } from './engine'

describe('offline bean glossary', () => {
  it('shows only entered facts with direct sources', () => {
    const hints = beanGlossary({ process: 'washed', variety: ' BOURBON ', origin: 'Киву', elevationM: { min: 1800, max: 1900 } }, 'ru')
    expect(hints.map(x => x.title)).toEqual(['Мытая обработка', 'Bourbon', 'Происхождение и высота'])
    expect(hints[2].text).toContain('Киву · 1800–1900 м')
    expect(hints.every(x => x.source.startsWith('https://'))).toBe(true)
  })

  it('keeps unknown varieties as written and gives no hints on empty input', () => {
    expect(beanGlossary({}, 'ru')).toEqual([])
    expect(beanGlossary({ variety: 'Введённый сорт' }, 'en')[0].text).toContain('no exact match')
    expect(beanGlossary({ variety: 'Bourbon mix' }, 'ru')[0].title).toBe('Разновидность: Bourbon mix')
  })

  it('does not turn a regional or processing label into brew parameters', () => {
    const bean = { id: 'one', name: 'Test', createdAt: 0 }
    const before = recommend(bean, 'v60')
    const after = recommend({ ...bean, origin: 'Киву', process: 'honey', variety: 'Bourbon', elevationM: { min: 1850, max: 1850 } }, 'v60')
    expect(after).toMatchObject({ ratio: before.ratio, temp: before.temp, size: before.size, bloom: before.bloom })
  })
})
