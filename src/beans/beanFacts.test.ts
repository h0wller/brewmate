import { describe, expect, it } from 'vitest'
import { formatBeanElevation, parseBeanElevation, readBeanElevation } from './beanFacts'
import { readPackageLabel } from '../ai/packageLabel'
import { recommend } from './engine'
import { sanitizeData } from '../sync/merge'
import type { BeanProfile } from '../types'

describe('bean facts remain distinct from brew measurements', () => {
  it('preserves both range ends and does not infer a unit or repair invalid numbers', () => {
    expect(parseBeanElevation('1750–1950 м')).toEqual({ min: 1750, max: 1950 })
    expect(parseBeanElevation('1800')).toEqual({ min: 1800, max: 1800 })
    expect(parseBeanElevation('1950–1750')).toBeUndefined()
    expect(parseBeanElevation('1800 ft')).toBeUndefined()
    expect(readBeanElevation({ min: '1800', max: 2000 })).toBeUndefined()
    expect(formatBeanElevation({ min: 1700, max: 1950 })).toBe('1700–1950')
  })
  it('recognizes explicit metadata and preserves it when admitting synced beans', () => {
    const facts = readPackageLabel({ name: 'Kivu', origin: 'Руанда', variety: ' Bourbon ', process: 'wet-hull', elevationM: { min: 1800, max: 2000 } })!
    expect(facts).toMatchObject({ variety: 'Bourbon', process: 'wet-hull', elevationM: { min: 1800, max: 2000 } })
    const record = { id: 'lot-1', createdAt: 1, ...facts }
    expect(sanitizeData({ beans: [record] }).beans).toEqual([record])
    expect(readPackageLabel({ name: 'Kivu', elevationM: { min: 2000, max: 1800 } })!.elevationM).toBeUndefined()
  })
  it('does not make up temperature, ratio or grind deltas from origin, varietal, altitude or processing', () => {
    const bean: BeanProfile = { id: 'lot', name: 'Kivu', createdAt: 1 }
    const a = recommend(bean, 'v60')
    const b = recommend({ ...bean, origin: 'Руанда', variety: 'Bourbon', process: 'natural', elevationM: { min: 1800, max: 2000 } }, 'v60')
    expect([b.temp, b.ratio, b.size, b.bloom]).toEqual([a.temp, a.ratio, a.size, a.bloom])
    expect(recommend({ ...bean, roastLevel: 'light' }, 'v60').temp).toBeGreaterThan(a.temp)
  })
})

it('retains a separately confirmed processing description without changing recipe recommendations',()=>{
 const bean: BeanProfile={id:'literal',name:'Guava',createdAt:1}
 const record={...bean,processLabelText:'натуральная+лактик'}
 expect(sanitizeData({beans:[record]}).beans).toEqual([record])
 expect(recommend(record,'v60')).toEqual(recommend(bean,'v60'))
})
