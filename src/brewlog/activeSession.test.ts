import { describe, expect, it } from 'vitest'
import {
  activeBrewSessionKey,
  brewPlanWitness,
  inspectBrewPlan,
  beginActiveBrewSession,
  clearActiveBrewSession,
  getActiveBrewSessionStatus,
  hasActiveBrewSession,
  inspectActiveBrewSession,
  restoreActiveBrewSession,
  saveActiveBrewSession,
} from './activeSession'
import type { Recipe, WeightSample } from '../types'
import { subscribeStorageError } from '../storageError'
import type { StorageErrorInfo } from '../storageError'

function memoryStorage() {
  const entries = new Map<string, string>()
  return {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => { entries.set(key, value) },
    removeItem: (key: string) => { entries.delete(key) },
    raw: (key: string) => entries.get(key),
  }
}

const recipeId = 'recipe:ethiopia/washed'
const curve: WeightSample[] = [{ t: 0, g: 0 }, { t: 1, g: 15 }, { t: 2, g: 30 }]

describe('active brew session persistence', () => {
  it.each(['{broken', JSON.stringify({
    version: 2, recipeId, status: 'pause', elapsed: 12, savedAt: 1000, samples: [],
  })])('does not erase opaque draft bytes while reading recipe status', raw => {
    const storage = memoryStorage()
    const key = activeBrewSessionKey(recipeId)
    storage.setItem(key, raw)
    expect(getActiveBrewSessionStatus(storage, recipeId)).toBeNull()
    expect(inspectActiveBrewSession(storage, recipeId)).toEqual({ kind: 'unknown' })
    expect(storage.getItem(key)).toBe(raw)
  })

  it('stores a local session under a recipe-specific versioned key', () => {
    const storage = memoryStorage()

    expect(saveActiveBrewSession(storage, {
      recipeId, status: 'run', elapsed: 2, savedAt: 1000, samples: curve,
    })).toBe(true)

    expect(storage.getItem(activeBrewSessionKey(recipeId))).toContain('"version":1')
    expect(hasActiveBrewSession(storage, recipeId)).toBe(true)
    expect(hasActiveBrewSession(storage, 'another-recipe')).toBe(false)
  })

  it('preserves per-sample instrument evidence through active-session save and restore', () => {
    const storage = memoryStorage()
    const sample: WeightSample = {
      t: 4.5,
      g: 23.2,
      evidence: {
        version: 1,
        kind: 'instrument_reading',
        instrument: {
          type: 'scale',
          transport: 'web_bluetooth',
          driverId: 'futula',
          driverLabel: 'FUTULA / LFSmart',
        },
        sourceUnit: 'г',
        deviceValueG: 24.7,
        siteTareOffsetG: 1.5,
        deviceStable: true,
        receivedAtMs: 1_700_000_000_123,
      },
    }

    expect(saveActiveBrewSession(storage, {
      recipeId, status: 'pause', elapsed: 5, savedAt: 10_000, samples: [sample],
    })).toBe(true)

    expect(restoreActiveBrewSession(storage, recipeId, 180, 90_000)?.samples).toEqual([sample])
  })

  it('restores a running session as paused and projects elapsed wall-clock time', () => {
    const storage = memoryStorage()
    saveActiveBrewSession(storage, {
      recipeId, status: 'run', elapsed: 12.5, savedAt: 10_000, samples: curve,
    })

    const restored = restoreActiveBrewSession(storage, recipeId, 180, 15_000)

    expect(restored).toEqual({
      status: 'pause', elapsed: 17.5, samples: curve, restored: true,
    })
  })

  it('keeps paused elapsed time frozen while preserving the weight curve', () => {
    const storage = memoryStorage()
    saveActiveBrewSession(storage, {
      recipeId, status: 'pause', elapsed: 42, savedAt: 10_000, samples: curve,
    })

    expect(restoreActiveBrewSession(storage, recipeId, 180, 90_000)).toEqual({
      status: 'pause', elapsed: 42, samples: curve, restored: true,
    })
  })

  it('keeps a completed unlogged brew and its curve available', () => {
    const storage = memoryStorage()
    saveActiveBrewSession(storage, {
      recipeId, status: 'done', elapsed: 180, savedAt: 10_000, samples: curve,
    })

    expect(restoreActiveBrewSession(storage, recipeId, 180, 90_000)).toEqual({
      status: 'done', elapsed: 180, samples: curve, restored: true,
    })
  })

  it('marks a running session done when projected elapsed time reaches the recipe duration', () => {
    const storage = memoryStorage()
    saveActiveBrewSession(storage, {
      recipeId, status: 'run', elapsed: 178, savedAt: 10_000, samples: curve,
    })

    expect(restoreActiveBrewSession(storage, recipeId, 180, 13_000)).toEqual({
      status: 'done', elapsed: 180, samples: curve, restored: true,
    })
  })

  it('restores a manual-finish brew beyond its plan without truncating the recorded time', () => {
    const storage = memoryStorage()
    const samples = [...curve, { t: 240, g: 241 }]
    saveActiveBrewSession(storage, { recipeId, status: 'run', elapsed: 240, savedAt: 10_000, samples })
    expect(restoreActiveBrewSession(storage, recipeId, 205, 20_000, true)).toEqual({
      status: 'pause', elapsed: 250, samples, restored: true,
    })
    saveActiveBrewSession(storage, { recipeId, status: 'done', elapsed: 260, savedAt: 20_000, samples })
    expect(restoreActiveBrewSession(storage, recipeId, 205, 40_000, true)).toEqual({
      status: 'done', elapsed: 260, samples, restored: true,
    })
  })

  it('does not project a negative duration when the device clock moved backwards', () => {
    const storage = memoryStorage()
    saveActiveBrewSession(storage, {
      recipeId, status: 'run', elapsed: 12, savedAt: 10_000, samples: curve,
    })

    expect(restoreActiveBrewSession(storage, recipeId, 180, 5_000)?.elapsed).toBe(12)
  })

  it('clamps elapsed and drops malformed weight samples without breaking recovery', () => {
    const storage = memoryStorage()
    storage.setItem(activeBrewSessionKey(recipeId), JSON.stringify({
      version: 1, recipeId, status: 'pause', elapsed: 500, savedAt: 10_000,
      samples: [{ t: 0, g: 0 }, { t: 'bad', g: 20 }, { t: 3, g: 40 }],
    }))

    expect(restoreActiveBrewSession(storage, recipeId, 180, 20_000)).toEqual({
      status: 'done', elapsed: 180, samples: [{ t: 0, g: 0 }, { t: 3, g: 40 }], restored: true,
    })
  })

  it('clears corrupt session JSON without breaking other local storage keys', () => {
    const storage = memoryStorage()
    storage.setItem(activeBrewSessionKey(recipeId), '{broken')
    storage.setItem('brewmate.recipes.v1', '[{"id":"keep"}]')

    expect(restoreActiveBrewSession(storage, recipeId, 180, 20_000)).toBeNull()
    expect(storage.getItem(activeBrewSessionKey(recipeId))).toBeNull()
    expect(storage.getItem('brewmate.recipes.v1')).toBe('[{"id":"keep"}]')
  })


  it('bounds the stored curve to 240 points while keeping its endpoints', () => {
    const storage = memoryStorage()
    const samples = Array.from({ length: 500 }, (_, index) => ({ t: index, g: index * 2 }))

    saveActiveBrewSession(storage, {
      recipeId, status: 'run', elapsed: 499, savedAt: 10_000, samples,
    })

    const saved = JSON.parse(storage.raw(activeBrewSessionKey(recipeId)) ?? '{}')
    expect(saved.samples).toHaveLength(240)
    expect(saved.samples[0]).toEqual({ t: 0, g: 0 })
    expect(saved.samples.at(-1)).toEqual({ t: 499, g: 998 })
  })



  it('removes a previous draft before attempting to save a new brew', () => {
    const storage = memoryStorage()
    saveActiveBrewSession(storage, { recipeId, status: 'done', elapsed: 180, savedAt: 1, samples: curve })
    const failingStorage = {
      ...storage,
      setItem: () => { throw new Error('QuotaExceededError') },
    }
    const warnings: string[] = []
    const unsubscribe = subscribeStorageError(error => warnings.push(error.key))

    const result = beginActiveBrewSession(failingStorage, {
      recipeId, status: 'run', elapsed: 0, savedAt: 2, samples: [],
    })

    expect(result).toEqual({ cleared: true, saved: false })
    expect(storage.getItem(activeBrewSessionKey(recipeId))).toBeNull()
    expect(warnings).toEqual([activeBrewSessionKey(recipeId)])
    unsubscribe()
  })

  it('does not overwrite a draft when the previous draft cannot be removed', () => {
    const original = JSON.stringify({ version: 1, recipeId, status: 'pause', elapsed: 30, savedAt: 1, samples: curve })
    let writes = 0
    const storage = {
      getItem: (_key: string) => original,
      setItem: () => { writes += 1 },
      removeItem: () => { throw new Error('StorageUnavailable') },
    }
    const events: StorageErrorInfo[] = []
    const unsubscribe = subscribeStorageError(event => events.push(event))

    try {
      expect(beginActiveBrewSession(storage, {
        recipeId, status: 'run', elapsed: 0, savedAt: 2, samples: [],
      })).toEqual({ cleared: false, saved: false })
      expect(writes).toBe(0)
      expect(storage.getItem(activeBrewSessionKey(recipeId))).toBe(original)
      expect(events).toEqual([{
        key: activeBrewSessionKey(recipeId),
        message: 'StorageUnavailable',
        operation: 'remove',
      }])
    } finally {
      unsubscribe()
    }
  })

  it('distinguishes a completed unlogged brew from a resumable session', () => {
    const storage = memoryStorage()
    saveActiveBrewSession(storage, { recipeId, status: 'done', elapsed: 180, savedAt: 1, samples: curve })

    expect(getActiveBrewSessionStatus(storage, recipeId)).toBe('done')

    saveActiveBrewSession(storage, { recipeId, status: 'pause', elapsed: 20, savedAt: 2, samples: curve })
    expect(getActiveBrewSessionStatus(storage, recipeId)).toBe('pause')
  })

  it('clears a draft only for the selected recipe', () => {
    const storage = memoryStorage()
    saveActiveBrewSession(storage, { recipeId, status: 'pause', elapsed: 10, savedAt: 1, samples: [] })
    saveActiveBrewSession(storage, { recipeId: 'other', status: 'pause', elapsed: 20, savedAt: 1, samples: [] })

    expect(clearActiveBrewSession(storage, recipeId)).toBe(true)
    expect(hasActiveBrewSession(storage, recipeId)).toBe(false)
    expect(hasActiveBrewSession(storage, 'other')).toBe(true)
  })

  it('reports quota errors instead of claiming that a session was persisted', () => {
    const storage = {
      getItem: () => null,
      setItem: () => { throw new Error('QuotaExceededError') },
      removeItem: () => {},
    }
    const warnings: string[] = []
    const unsubscribe = subscribeStorageError(error => warnings.push(error.key))
    expect(saveActiveBrewSession(storage, {
      recipeId, status: 'run', elapsed: 1, savedAt: 1, samples: [],
    })).toBe(false)
    expect(warnings).toEqual([activeBrewSessionKey(recipeId)])
    unsubscribe()
  })

  it('reports failures when a saved draft cannot be cleared as removal failures', () => {
    const original = JSON.stringify({ version: 1, recipeId, status: 'pause', elapsed: 20, savedAt: 1, samples: curve })
    const storage = {
      getItem: (_key: string) => original,
      setItem: () => {},
      removeItem: () => { throw new Error('StorageUnavailable') },
    }
    const events: StorageErrorInfo[] = []
    const unsubscribe = subscribeStorageError(event => events.push(event))

    try {
      expect(clearActiveBrewSession(storage, recipeId)).toBe(false)
      expect(storage.getItem(activeBrewSessionKey(recipeId))).toBe(original)
      expect(events).toEqual([{
        key: activeBrewSessionKey(recipeId),
        message: 'StorageUnavailable',
        operation: 'remove',
      }])
    } finally {
      unsubscribe()
    }
  })

  it('classifies a failed cleanup of corrupt draft JSON as a removal failure', () => {
    const corrupt = '{broken'
    const storage = {
      getItem: (_key: string) => corrupt,
      setItem: () => {},
      removeItem: () => { throw new Error('StorageUnavailable') },
    }
    const events: StorageErrorInfo[] = []
    const unsubscribe = subscribeStorageError(event => events.push(event))

    try {
      expect(restoreActiveBrewSession(storage, recipeId, 180, 20_000)).toBeNull()
      expect(storage.getItem(activeBrewSessionKey(recipeId))).toBe(corrupt)
      expect(events).toEqual([{
        key: activeBrewSessionKey(recipeId),
        message: 'StorageUnavailable',
        operation: 'remove',
      }])
    } finally {
      unsubscribe()
    }
  })

  it('strips malformed or arithmetically inconsistent evidence while preserving curve coordinates', () => {
    const storage = memoryStorage()
    const validEvidence = {
      version: 1,
      kind: 'instrument_reading',
      instrument: {
        type: 'scale',
        transport: 'web_bluetooth',
        driverId: 'futula',
        driverLabel: 'FUTULA / LFSmart',
      },
      sourceUnit: 'г',
      deviceValueG: 24.7,
      siteTareOffsetG: 1.5,
      deviceStable: true,
      receivedAtMs: 1_700_000_000_123,
    }
    const inconsistentEvidence = {
      ...validEvidence,
      deviceValueG: 25.5,
    }
    const malformedEvidence = {
      ...validEvidence,
      instrument: null,
    }
    storage.setItem(activeBrewSessionKey(recipeId), JSON.stringify({
      version: 1,
      recipeId,
      status: 'pause',
      elapsed: 5,
      savedAt: 10_000,
      samples: [
        { t: 1, g: 999, evidence: inconsistentEvidence },
        { t: 2, g: 20, retainedPointField: 'keep-me', evidence: malformedEvidence },
        { t: 3, g: 23.2, evidence: validEvidence },
      ],
    }))

    expect(restoreActiveBrewSession(storage, recipeId, 180, 90_000)?.samples).toEqual([
      { t: 1, g: 999 },
      { t: 2, g: 20, retainedPointField: 'keep-me' },
      { t: 3, g: 23.2, evidence: validEvidence },
    ])
  })

})

it('freezes just the chosen water at start and retains it on pause without inventing unknown values', () => {
  const storage = memoryStorage()
  const profile = { id: 'one', name: 'Фильтр', gh: 0, tds: 87, source: 'Личная заметка' }
  const session = { recipeId: 'v60', status: 'run' as const, savedAt: 1, elapsed: 0, samples: [], waterSnapshot: profile }
  beginActiveBrewSession(storage, session)
  profile.gh = 50
  const restored = restoreActiveBrewSession(storage, 'v60', 90, 1001)
  expect(restored?.status).toBe('pause')
  expect(restored?.waterSnapshot).toStrictEqual({ name: 'Фильтр', gh: 0, tds: 87 })
  expect(JSON.parse(storage.raw(activeBrewSessionKey('v60'))!).waterSnapshot).toEqual(restored?.waterSnapshot)
  beginActiveBrewSession(storage, { ...session, waterSnapshot: undefined })
  expect(restoreActiveBrewSession(storage, 'v60', 90, 1001)?.waterSnapshot).toBeUndefined()
})

describe('draft plan binding',()=>{
  const recipe:Recipe={id:recipeId,title:'Moccamaster',method:'moccamaster',doseG:60,waterG:1000,tempC:94,createdAt:1,steps:[{duration:15,pourTo:1000}]}
  it('binds immutable brew fields and ignores favorite, updatedAt and key order',()=>{
    const witness=brewPlanWitness(recipe)
    expect(brewPlanWitness({...recipe,favorite:true,updatedAt:2})).toBe(witness)
    expect(brewPlanWitness({...recipe,doseG:75})).not.toBe(witness)
    expect(brewPlanWitness({...recipe,steps:[{duration:15,pourTo:1250}]})).not.toBe(witness)
    expect(brewPlanWitness({...recipe,createdAt:2})).not.toBe(witness)
  })
  it('blocks changed or unbound drafts without writing or deleting original bytes',()=>{
    const storage=memoryStorage();const key=activeBrewSessionKey(recipeId);const witness=brewPlanWitness(recipe)
    const draft={recipeId,status:'pause' as const,elapsed:12,savedAt:1000,samples:curve}
    expect(inspectBrewPlan(storage,recipeId,witness)).toEqual({kind:'none'})
    saveActiveBrewSession(storage,draft)
    const legacy=storage.getItem(key)
    expect(inspectBrewPlan(storage,recipeId,witness)).toEqual({kind:'blocked',reason:'unbound',raw:legacy})
    expect(storage.getItem(key)).toBe(legacy)
    saveActiveBrewSession(storage,{...draft,planWitness:witness})
    const encoded=storage.getItem(key)
    expect(inspectBrewPlan(storage,recipeId,witness)).toMatchObject({kind:'match',session:{planWitness:witness}})
    expect(inspectBrewPlan(storage,recipeId,brewPlanWitness({...recipe,doseG:75}))).toEqual({kind:'blocked',reason:'changed',raw:encoded})
    expect(storage.getItem(key)).toBe(encoded)
  })
})

it('unconfirmed time gaps survive a round trip; a malformed list blocks without erasing the draft', () => {
  const rows = new Map<string, string>()
  const storage = { getItem: (k: string) => rows.get(k) ?? null, setItem: (k: string, v: string) => void rows.set(k, v) }
  const key = activeBrewSessionKey('v60')
  saveActiveBrewSession(storage, { recipeId: 'v60', planWitness: 'w', status: 'pause', elapsed: 5, savedAt: 1, samples: [], gaps: [{ at: 5, s: 60 }] })
  expect(inspectBrewPlan(storage, 'v60', 'w')).toMatchObject({ kind: 'match', session: { gaps: [{ at: 5, s: 60 }] } })
  const bad = rows.get(key)!.replace('"s":60', '"s":-60')
  rows.set(key, bad)
  expect(inspectBrewPlan(storage, 'v60', 'w')).toMatchObject({ kind: 'blocked', reason: 'unreadable' })
  expect(rows.get(key)).toBe(bad)
})
