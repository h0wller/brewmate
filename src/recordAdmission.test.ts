import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readStoredBeans, readStoredSessions } from './storage'
import { createBeanEditQueue } from './beans/editQueue'
import type { BeanProfile } from './types'

const bean = { id: 'bean', name: 'Original', createdAt: 100, updatedAt: 110 }
const lot = { id: 'lot', name: 'Lot', assessmentVersion: 2, quality: { flavor: 7, aroma: null },
  cups: { sweetness: Array(5).fill(null), uniformity: Array(5).fill(null), clean: Array(5).fill(null) },
  defects: [], defectsReviewed: false }
const session = { id: 'cup', title: 'Cup', form: 'sca', createdAt: 100, updatedAt: 110, lots: [lot] }
const B = 'brewmate.beans.v1', C = 'brewmate.cupping.v1'
let store: Map<string, string>
beforeEach(() => {
  store = new Map()
  vi.stubGlobal('localStorage', { getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value) })
})
afterEach(() => vi.unstubAllGlobals())

describe('strict record source admission', () => {
  it.each([{ ...bean, name: {} }, { ...bean, notes: [] }, { ...bean, createdAt: '100' }])('rejects incompatible Bean shape without writing: %j', row => {
    const raw = JSON.stringify([row])
    store.set(B, raw)
    expect(() => readStoredBeans()).toThrow()
    expect(store.get(B)).toBe(raw)
  })
  it.each([
    { ...session, lots: [] },
    { ...session, lots: [{ ...lot, quality: null }] },
    { ...session, lots: [{ ...lot, cups: {} }] },
    { ...session, lots: [{ ...lot, defects: null }] },
    { ...session, lots: [{ ...lot, assessmentVersion: 9 }] },
    { ...session, lots: [{ ...lot, quality: { flavor: '7' } }] },
  ])('rejects incompatible session without normalizing: %j', row => {
    const raw = JSON.stringify([row])
    store.set(C, raw)
    expect(() => readStoredSessions()).toThrow()
    expect(store.get(C)).toBe(raw)
  })
  it('preserves supported legacy, incomplete scores and unknown fields exactly', () => {
    const legacy = { ...session, id: 'legacy', lots: [{ ...lot, assessmentVersion: undefined, legacyConfirmed: false,
      cups: { sweetness: Array(5).fill(true), uniformity: Array(5).fill(true), clean: Array(5).fill(false) } }] }
    const modern = { ...session, extra: { opaque: [1, 2] } }
    const raw = JSON.stringify([legacy, modern])
    store.set(C, raw)
    expect(readStoredSessions()).toEqual(JSON.parse(raw))
    expect(store.get(C)).toBe(raw)
  })
  it('retains conflicting draft if fresh row has invalid name even with same ID', async () => {
    const queue = createBeanEditQueue([bean], {
      withLock: async <R>(operation: () => R): Promise<R> => operation(),
      commit: () => ({ error: 'conflict' }),
      onState: () => {},
    })
    const draft: BeanProfile = { ...bean, name: 'Draft' }
    expect(await queue.edit(bean, draft)).toBe(false)
    const raw = JSON.stringify([{ ...bean, name: {} }])
    store.set(B, raw)
    expect(await queue.discard(draft, readStoredBeans)).toBe(false)
    expect(queue.drafts()).toEqual([{ expected: bean, desired: draft }])
    expect(store.get(B)).toBe(raw)
  })
})
