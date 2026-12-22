import { describe, expect, it } from 'vitest'
import { bundledGlossary } from './glossarySnapshot'
import { searchGlossary, groupByCategory, normalizeSearch } from './glossarySearch'
import { beanGlossary } from './glossary'
const find = (query: string) => searchGlossary(query, bundledGlossary).map(row => row.id)
describe('offline catalogue search', () => {
  it.each(['SL28', 'SL 28', 'SL-28', 'ＳＬ２８', 'sl‑28'])('finds SL28 for %s', query => { expect(find(query)).toEqual(['variety:sl28']) })
  it.each(['Gesha', 'Geisha', 'Гейша', 'Геша'])('finds Gesha for %s', query => { expect(find(query)).toEqual(['variety:gesha']) })
  it('searches both languages without mutating entries', () => {
    expect(find('Washed')).toEqual(['process:washed'])
    expect(find('Мытая')).toEqual(['process:washed'])
    expect(searchGlossary('Washed', bundledGlossary)[0].title.ru).toBe('Мытая обработка')
    expect(find('Руиру 11')).toEqual(['variety:ruiru 11'])
  })
  it('retains the specific Ruiru 11 ID in the existing bean lookup', () => {
    expect(beanGlossary({ variety: 'Ruiru 11' }, 'ru')[0].id).toBe('variety:ruiru 11')
    expect(beanGlossary({ variety: 'Ruiru 12' }, 'ru')[0].id).toBe('unknown')
  })
  it.each(['unknownXYZ','SL99','', '  ', '---'])('does not substitute a variety for %s', query => { expect(find(query)).toEqual([]) })
  it('groups all seed entries', () => {
    const groups = groupByCategory([...bundledGlossary.entries.values()])
    expect([groups.varieties.length, groups.processes.length, groups.origins.length, groups.other.length]).toEqual([8,3,1,0])
    expect(normalizeSearch('SL 28')).toBe('sl28')
  })
})
