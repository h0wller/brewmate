import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { deleteStoredBean } from './storage'
import type { BeanProfile } from './types'

const key = 'brewmate.beans.v1'
const markerKey = 'brewmate.deleted.v1'
const bean: BeanProfile = { id: 'one', name: 'Original', createdAt: 100, updatedAt: 110 }
const other: BeanProfile = { id: 'other', name: 'Other', createdAt: 200, updatedAt: 210 }
let store: Map<string, string>
let writes: string[]
let failKey: string | undefined
let ignoreMarker = false
beforeEach(() => {
  store = new Map([[key, JSON.stringify([bean, other])], [markerKey, JSON.stringify({ historic: 50 })]])
  writes = []
  failKey = undefined
  ignoreMarker = false
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, value: string) => {
      writes.push(k)
      if (k === failKey) throw new Error('QuotaExceededError')
      if (k === markerKey && ignoreMarker) return
      store.set(k, value)
    },
  })
})
afterEach(() => vi.unstubAllGlobals())

describe('Bean deletion kernel', () => {
  it('confirms marker first, preserves unrelated row and historical marker', () => {
    expect(deleteStoredBean(bean, 120)).toEqual({ status: 'deleted', deleted: { historic: 50, one: 120 }, beans: [other] })
    expect(writes).toEqual([markerKey, key])
    expect(JSON.parse(store.get(key)!)).toEqual([other])
  })
  it('uses the current revision when the clock is behind', () => {
    expect(deleteStoredBean(bean, 90)).toMatchObject({ status: 'deleted', deleted: { one: 110 } })
  })
  it('does not remove the row when marker persistence fails', () => {
    failKey = markerKey
    const before = [...store]
    expect(deleteStoredBean(bean, 120)).toEqual({ status: 'failed', pendingAt: 120 })
    expect([...store]).toEqual(before)
    expect(writes).toEqual([markerKey])
  })
  it('does not remove the row if the claimed marker write is not confirmed', () => {
    ignoreMarker = true
    const before = [...store]
    expect(deleteStoredBean(bean, 120)).toEqual({ status: 'failed' })
    expect([...store]).toEqual(before)
    expect(writes).toEqual([markerKey])
  })
  it('retains a partial marker and retries the same intent without advancing it', () => {
    failKey = key
    expect(deleteStoredBean(bean, 120)).toEqual({ status: 'marker_only', deleted: { historic: 50, one: 120 } })
    expect(JSON.parse(store.get(key)!)).toEqual([bean, other])
    failKey = undefined
    writes = []
    expect(deleteStoredBean(bean, 500)).toEqual({ status: 'deleted', deleted: { historic: 50, one: 120 }, beans: [other] })
    expect(writes).toEqual([key])
    writes = []
    expect(deleteStoredBean(bean, 600)).toMatchObject({ status: 'deleted', deleted: { one: 120 } })
    expect(writes).toEqual([])
  })
  it.each([{ ...bean, updatedAt: 111 }, { ...bean, name: 'Different content' }])('refuses stale expected row: %j', current => {
    store.set(key, JSON.stringify([current, other]))
    const before = [...store]
    expect(deleteStoredBean(bean, 120)).toEqual({ status: 'failed' })
    expect([...store]).toEqual(before)
    expect(writes).toEqual([])
  })
  it.each(['brewmate.recipes.v1', 'brewmate.cupping.v1', 'brewmate.logs.v1', 'brewmate.grindchecks.v1', 'brewmate.dial-in-profiles.v1'])('refuses ambiguous shared marker identity in %s', slot => {
    store.set(slot, JSON.stringify([{ id: bean.id }]))
    const before = [...store]
    expect(deleteStoredBean(bean, 120)).toEqual({ status: 'failed' })
    expect([...store]).toEqual(before)
    expect(writes).toEqual([])
  })
  it('refuses unreadable other collection rather than assume unique identity', () => {
    store.set('brewmate.cupping.v1', '{')
    const before = [...store]
    expect(deleteStoredBean(bean, 120)).toEqual({ status: 'failed' })
    expect([...store]).toEqual(before)
    expect(writes).toEqual([])
  })
  it('does not invent a deletion marker for an absent unmarked row', () => {
    store.set(key, JSON.stringify([other]))
    const before = [...store]
    expect(deleteStoredBean(bean, 120)).toEqual({ status: 'failed' })
    expect([...store]).toEqual(before)
  })
})
