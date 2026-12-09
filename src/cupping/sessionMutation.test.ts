import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CuppingSession } from './types'
import { emptyLot } from './cupping/sca'
import { deleteStoredSession, mutateStoredSession, readStoredSessions, mutateStoredBean } from './storage'

const key = 'brewmate.cupping.v1'
const marker = 'brewmate.deleted.v1'
const make = (id: string): CuppingSession => ({
  id, title: id, form: 'sca', createdAt: 100, updatedAt: 110,
  lots: [{ ...emptyLot('Lot'), id: id + '-lot', quality: { flavor: 7, aroma: null } }],
})
const session = make('session')
const other = make('other')
let store: Map<string, string>
let writes: string[]
let failKey: string | undefined
beforeEach(() => {
  store = new Map([[key, JSON.stringify([session, other])], [marker, '{"historic":50}']])
  writes = []
  failKey = undefined
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, value: string) => {
      writes.push(k)
      if (k === failKey) throw new Error('quota')
      store.set(k, value)
    },
  })
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('shared cupping mutation kernel', () => {
  it('creates a distinct session without filling missing sensory scores', () => {
    const created = make('new')
    expect(mutateStoredSession({ kind: 'create', record: created })).toHaveProperty('records')
    expect(readStoredSessions()).toEqual([expect.objectContaining({ ...created, updatedAt: expect.any(Number) }), session, other])
    expect(writes).toEqual([key])
  })
  it('preserves null and unknown sensory evidence and advances the revision', () => {
    const original = { ...session, future: { version: 9 }, lots: [{ ...session.lots[0], opaque: [1, 2] }] }
    store.set(key, JSON.stringify([original, other]))
    vi.spyOn(Date, 'now').mockReturnValue(105)
    const desired = { ...original, lots: [{ ...original.lots[0], quality: { flavor: 7.25, aroma: null } }] }
    expect(mutateStoredSession({ kind: 'edit', expected: original, record: desired })).toEqual({ records: [{ ...desired, updatedAt: 111 }, other] })
  })
  it('rejects stale same-revision sensory differences without writing', () => {
    store.set(key, JSON.stringify([{ ...session, title: 'Sibling' }, other]))
    const before = [...store]
    expect(mutateStoredSession({ kind: 'edit', expected: session, record: { ...session, title: 'Mine' } })).toHaveProperty('error')
    expect([...store]).toEqual(before)
    expect(writes).toEqual([])
  })
  it('rejects duplicate lot identity and a session without lots', () => {
    for (const lots of [[], [session.lots[0], session.lots[0]]]) {
      expect(mutateStoredSession({ kind: 'edit', expected: session, record: { ...session, lots } })).toHaveProperty('error')
    }
    expect(writes).toEqual([])
  })
  it('conservatively refuses even older markers for edits, without changing them', () => {
    store.set(marker, '{"session":90,"bean":90}')
    store.set('brewmate.beans.v1', JSON.stringify([{ id: 'bean', name: 'Bean', createdAt: 100, updatedAt: 110 }]))
    const before = [...store]
    expect(mutateStoredSession({ kind: 'edit', expected: session, record: { ...session, title: 'Mine' } })).toHaveProperty('error')
    const bean = { id: 'bean', name: 'Bean', createdAt: 100, updatedAt: 110 }
    expect(mutateStoredBean({ kind: 'edit', expected: bean, bean: { ...bean, name: 'Mine' } })).toHaveProperty('error')
    expect([...store]).toEqual(before)
  })
  it('refuses corrupt source instead of treating it as empty', () => {
    store.set(key, '{')
    expect(mutateStoredSession({ kind: 'create', record: make('new') })).toHaveProperty('error')
    expect(store.get(key)).toBe('{')
    expect(writes).toEqual([])
  })
  it('preserves source on a failed session write', () => {
    failKey = key
    const before = [...store]
    expect(mutateStoredSession({ kind: 'edit', expected: session, record: { ...session, title: 'Mine' } })).toHaveProperty('error')
    expect([...store]).toEqual(before)
  })
  it('retains marker on partial delete and retries without changing it', () => {
    failKey = key
    expect(deleteStoredSession(session, 120)).toEqual({ status: 'marker_only', deleted: { historic: 50, session: 120 } })
    expect(readStoredSessions()).toEqual([session, other])
    failKey = undefined
    writes = []
    expect(deleteStoredSession(session, 300)).toEqual({ status: 'deleted', deleted: { historic: 50, session: 120 }, records: [other] })
    expect(writes).toEqual([key])
  })
  it('does not remove a session when marker storage fails', () => {
    failKey = marker
    const before = [...store]
    expect(deleteStoredSession(session, 120)).toEqual({ status: 'failed', pendingAt: 120 })
    expect([...store]).toEqual(before)
    expect(writes).toEqual([marker])
  })
  it('refuses a shared marker for a Bean with the same ID', () => {
    store.set('brewmate.beans.v1', JSON.stringify([{ id: session.id }]))
    const before = [...store]
    expect(deleteStoredSession(session, 120)).toEqual({ status: 'failed' })
    expect([...store]).toEqual(before)
    expect(writes).toEqual([])
  })
})
