import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BeanProfile } from './types'
import { mutateStoredBean, readStoredBeans } from './storage'

const key = 'brewmate.beans.v1'
const markerKey = 'brewmate.deleted.v1'
const bean: BeanProfile = { id: 'one', name: 'Original', createdAt: 100, updatedAt: 110 }
const other: BeanProfile = { id: 'other', name: 'Other', createdAt: 200, updatedAt: 210 }
let store: Map<string, string>
let failWrite = false
let failRead = false

beforeEach(() => {
  store = new Map([[key, JSON.stringify([bean, other])], [markerKey, '{}']])
  failWrite = false
  failRead = false
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => {
      if (failRead) throw new Error('SecurityError')
      return store.get(k) ?? null
    },
    setItem: (k: string, value: string) => {
      if (failWrite) throw new Error('QuotaExceededError')
      store.set(k, value)
    },
  })
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('coordinated Bean mutation kernel', () => {
  it('creates only the intended row and preserves unrelated raw objects', () => {
    const newBean = { id: 'new', name: 'New', createdAt: 300 }
    const result = mutateStoredBean({ kind: 'create', bean: newBean })
    expect(result).toHaveProperty('beans')
    expect(readStoredBeans()).toEqual([expect.objectContaining(newBean), bean, other])
    expect(store.get(markerKey)).toBe('{}')
  })
  it('edits the expected identity with monotonic revision and preserves unknown fields', () => {
    const original = { ...bean, futureEvidence: { version: 9, opaque: [1, 2] } }
    store.set(key, JSON.stringify([original, other]))
    vi.spyOn(Date, 'now').mockReturnValue(105)
    expect(mutateStoredBean({ kind: 'edit', expected: original, bean: { ...original, name: 'Edited' } })).toHaveProperty('beans')
    expect(readStoredBeans()).toEqual([{ ...original, name: 'Edited', updatedAt: 111 }, other])
  })
  it.each([{ ...bean, updatedAt: 120, name: 'Sibling' }, { ...bean, name: 'Same revision different content' }])('refuses stale expected content without writing: $name', current => {
    store.set(key, JSON.stringify([current, other]))
    const before = [...store]
    expect(mutateStoredBean({ kind: 'edit', expected: bean, bean: { ...bean, name: 'Mine' } })).toHaveProperty('error')
    expect([...store]).toEqual(before)
  })
  it('does not create an existing ID or reuse a deleted ID', () => {
    store.set(markerKey, JSON.stringify({ retired: 300 }))
    const before = [...store]
    expect(mutateStoredBean({ kind: 'create', bean })).toHaveProperty('error')
    expect(mutateStoredBean({ kind: 'create', bean: { ...bean, id: 'retired' } })).toHaveProperty('error')
    expect([...store]).toEqual(before)
  })
  it('does not edit a marked row or change its identity', () => {
    store.set(markerKey, JSON.stringify({ one: 300 }))
    const before = [...store]
    expect(mutateStoredBean({ kind: 'edit', expected: bean, bean: { ...bean, name: 'Mine' } })).toHaveProperty('error')
    expect([...store]).toEqual(before)
    store.set(markerKey, '{}')
    const unmarked = [...store]
    expect(mutateStoredBean({ kind: 'edit', expected: bean, bean: { ...bean, createdAt: 200 } })).toHaveProperty('error')
    expect([...store]).toEqual(unmarked)
  })
  it.each(['{', '{}', JSON.stringify([bean, bean]), JSON.stringify([{ name: 'bad' }])])('refuses malformed or duplicate storage: %s', raw => {
    store.set(key, raw)
    const before = [...store]
    expect(mutateStoredBean({ kind: 'edit', expected: bean, bean: { ...bean, name: 'Mine' } })).toHaveProperty('error')
    expect([...store]).toEqual(before)
  })
  it('does not report success on storage read or write failure', () => {
    const before = [...store]
    failRead = true
    expect(mutateStoredBean({ kind: 'edit', expected: bean, bean: { ...bean, name: 'Mine' } })).toHaveProperty('error')
    failRead = false
    failWrite = true
    expect(mutateStoredBean({ kind: 'edit', expected: bean, bean: { ...bean, name: 'Mine' } })).toHaveProperty('error')
    expect([...store]).toEqual(before)
  })
})

it('preserves imported malformed literal as opaque data on unrelated edit',()=>{
 const original={...bean,processLabelText:{future:true}} as unknown as BeanProfile
 store.set(key,JSON.stringify([original,other]))
 expect(mutateStoredBean({kind:'edit',expected:original,bean:{...original,name:'Edited'}})).toHaveProperty('beans')
 expect(readStoredBeans()[0]).toMatchObject({name:'Edited',processLabelText:{future:true}})
})
