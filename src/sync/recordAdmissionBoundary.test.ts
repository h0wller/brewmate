import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CuppingSession } from '../types'
import { parseBackupJson } from '../backup'
import { emptyData } from './merge'
import { syncWithStore } from './sync'
import { applyLocalData } from './applyLocal'
import { captureMergeInput } from './mergeInputGuard'

const lot = { id: 'lot', name: 'Lot', assessmentVersion: 2 as const,
  quality: { flavor: 7, aroma: null, clean: 0 },
  cups: { sweetness: [null, false, true, null, null], uniformity: Array(5).fill(null), clean: Array(5).fill(null) },
  defects: [], defectsReviewed: false }
const session: CuppingSession = { id: 'cup', title: 'Cup', form: 'sca', createdAt: 100, updatedAt: 120, lots: [lot] }
const bean = { id: 'bean', name: 'Bean', createdAt: 100, updatedAt: 120 }
const local = { ...emptyData(), sessions: [session], beans: [bean] }
const invalid = [
  { sessions: [{ id: 'cup', createdAt: 100, updatedAt: 130 }] },
  { sessions: [{ ...session, updatedAt: 110, lots: [{ ...lot, assessmentVersion: 9, futureEvidence: [1, 2] }] }] },
  { sessions: [session, session] },
  { sessions: [{ ...session, id: '', futureEvidence: [3] }] },
  { sessions: null },
  { beans: [{ ...bean, name: {}, updatedAt: 130 }] },
]
const remote = (data: unknown) => ({ data, updatedAt: '2026-01-01T00:00:00Z' })
afterEach(() => vi.unstubAllGlobals())

describe('record admission before import and cloud merge', () => {
  it.each(invalid)('rejects incompatible raw backup and refuses cloud write: %j', async raw => {
    const input = JSON.stringify(raw)
    expect(() => parseBackupJson(input)).toThrow(/Несовместимые данные/)
    const write = vi.fn(async () => ({ updated: true, inserted: true }))
    const preserve = vi.fn(() => true)
    await expect(syncWithStore('synthetic', local, {
      read: async () => remote(JSON.parse(input)), insert: write, update: write,
    }, Date.now, preserve)).rejects.toThrow(/Несовместимые данные/)
    expect(write).not.toHaveBeenCalled()
    expect(preserve).not.toHaveBeenCalled()
  })
  it('allows compatible legacy and modern records with null, false, zero and opaque extra fields', async () => {
    const legacy = { ...session, id: 'legacy', lots: [{ ...lot, assessmentVersion: undefined }] }
    const newer = { ...session, updatedAt: 130, future: [1, 2] }
    const raw = JSON.parse(JSON.stringify({ sessions: [legacy, newer] }))
    expect(parseBackupJson(JSON.stringify(raw))).toEqual(raw)
    const update = vi.fn(async () => ({ updated: true }))
    const merged = await syncWithStore('synthetic', local, {
      read: async () => remote(raw), insert: async () => ({ inserted: false }), update,
    })
    expect(merged.sessions).toEqual(expect.arrayContaining([raw.sessions[0], newer]))
    expect(update).toHaveBeenCalledTimes(1)
  })
  it('checks each retry before writing a newly incompatible cloud payload', async () => {
    const read = vi.fn().mockResolvedValueOnce(remote({ sessions: [session] }))
      .mockResolvedValueOnce(remote({ sessions: invalid[0].sessions }))
    const update = vi.fn(async () => ({ updated: false, error: { message: 'SYNC_CAS_CONFLICT' } }))
    await expect(syncWithStore('synthetic', local, {
      read, update, insert: async () => ({ inserted: false }),
    })).rejects.toThrow(/Несовместимые данные/)
    expect(update).toHaveBeenCalledTimes(1)
  })
  it('refuses incompatible local input even when no cloud row exists', async () => {
    const insert = vi.fn(async () => ({ inserted: true }))
    const bad = { ...local, sessions: invalid[0].sessions } as unknown as typeof local
    await expect(syncWithStore('synthetic', bad, {
      read: async () => null, insert, update: async () => ({ updated: false }),
    })).rejects.toThrow(/Несовместимые данные/)
    expect(insert).not.toHaveBeenCalled()
  })
})

describe('local application guard', () => {
  const C = 'brewmate.cupping.v1', B = 'brewmate.beans.v1', D = 'brewmate.deleted.v1'
  const install = (failMarker = false) => {
    const data = new Map([[C, JSON.stringify([session])], [B, JSON.stringify([bean])], [D, '{}']])
    const setItem = vi.fn((key: string, value: string) => {
      if (failMarker && key === D) throw new Error('quota')
      data.set(key, value)
    })
    vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null, setItem })
    return { data, setItem }
  }
  it('retains cupping row when deletion marker fails', () => {
    const { data } = install(true)
    const before = data.get(C)
    const failed = applyLocalData({ ...local, sessions: [], deleted: { cup: 130 } })
    expect(failed).toContain('каппинги')
    expect(data.get(C)).toBe(before)
    expect(data.get(D)).toBe('{}')
  })
  it('refuses even a matching invalid render and source before write', () => {
    const { data, setItem } = install()
    const bad = { ...local, sessions: invalid[0].sessions } as unknown as typeof local
    data.set(C, JSON.stringify(bad.sessions))
    expect(() => captureMergeInput(bad)).toThrow(/Несовместимые данные/)
    expect(() => applyLocalData(local)).toThrow()
    expect(setItem).not.toHaveBeenCalled()
  })
  it('refuses invalid incoming before any local writes', () => {
    const { setItem } = install()
    expect(() => applyLocalData({ ...local, sessions: invalid[0].sessions } as unknown as typeof local)).toThrow(/Несовместимые данные/)
    expect(setItem).not.toHaveBeenCalled()
  })
})
