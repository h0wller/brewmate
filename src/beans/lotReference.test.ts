import { describe, expect, it } from 'vitest'
import { findLotReference, normalizeLotName } from './lotReference'

const mukera = () => {
  const reference = findLotReference('Эфиопия Мукера Анаэробный')
  if (!reference) throw new Error('Mukera reference is missing')
  return reference
}

describe('lot reference', () => {
  it('matches the lot name and aliases regardless of case, ё/е and spacing', () => {
    const id = mukera().id
    for (const name of [
      'Эфиопия Мукера Анаэробный',
      '  ЭФИОПИЯ   МУКЕРА   АНАЭРОБНЫЙ ',
    ]) expect(findLotReference(name)?.id).toBe(id)
    expect(normalizeLotName('  Ёлка   Мукера ')).toBe('елка мукера')
  })

  it('does not attach the anaerobic batch to a generic or Soaking label', () => {
    expect(findLotReference('Мукера')).toBeUndefined()
    expect(findLotReference('эфиопия мукера')).toBeUndefined()
    const soaking = findLotReference('Tasty Coffee Эфиопия Мукера Соакинг')
    expect(soaking?.source.url).toBe('https://shop.tastycoffee.ru/coffee/ethiopia-mukera-soaking')
    expect(soaking?.facts).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'region', value: 'Гедео' }),
      expect.objectContaining({ key: 'harvest', value: '2026' }),
    ]))
    expect(soaking?.facts.some(fact => fact.value === 'Гедеб')).toBe(false)
  })

  it('does not guess for another lot, an empty name or several matches', () => {
    expect(findLotReference('Эфиопия Иргачефф')).toBeUndefined()
    expect(findLotReference('   ')).toBeUndefined()
    const reference = mukera()
    expect(findLotReference(reference.lot, [reference, { ...reference, id: 'second' }])).toBeUndefined()
  })

  it('keeps roaster facts with their origin and one official source', () => {
    const reference = mukera()
    expect(reference.roaster).toBe('Tasty Coffee')
    expect(reference.brewing).toBe('для фильтра')
    expect(reference.source).toEqual({
      title: 'Эфиопия Мукера Анаэробный',
      publisher: 'Tasty Coffee',
      url: 'https://shop.tastycoffee.ru/coffee/ethiopia-mukera-anaerobic',
      fetchedAt: '2026-12-21',
    })
    expect(reference.facts.length).toBeGreaterThan(0)
    expect(new Set(reference.facts.map(fact => fact.key)).size).toBe(reference.facts.length)
    for (const fact of reference.facts) {
      expect(fact.origin).toBe('roaster')
      expect(fact.label.trim()).not.toBe('')
      expect(fact.value.trim()).not.toBe('')
    }
    const values = reference.facts.map(fact => `${fact.label}: ${fact.value}`).join(' · ')
    expect(values).toContain('Гедеб')
    expect(values).toContain('анаэробная натуральная ферментация')
    expect(values).toContain('2000–2200 м')
    expect(values).toContain('Ананас, манго, ежевика, ликёрная конфета')
  })

  it('adds no temperature, dose or Switch recipe and says the page lacks one', () => {
    const reference = mukera()
    expect(reference.roasterSwitchRecipe).toBe('none-found')
    const facts = reference.facts.map(fact => `${fact.label}: ${fact.value}`).join(' · ')
    expect(facts).not.toMatch(/температур|°C|доз|грамм|switch/i)
    expect(reference.notes.join(' ')).toContain('Страница лота не подтверждает рецепт Hario Switch')
  })
})
