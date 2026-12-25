import { afterEach, describe, expect, it, vi } from 'vitest'
import { hasHiddenRecipeGrindFields } from '../grinders/grind'
import { emptyData, sanitizeData } from './merge'
import { syncAll, syncWithStore, SyncJournalUnavailableError } from './sync'
import type { BrewLog, Recipe } from '../types'


afterEach(() => vi.unstubAllGlobals())

describe('syncAll request authorization header', () => {
  it.each(['', ' \t '])('rejects a blank code %j before any network request, even with create authorization',async code=>{
    const fetch=vi.fn(async()=>new Response('[]',{status:200}))
    vi.stubGlobal('fetch',fetch)
    await expect(syncAll({url:'https://brewmate-test.supabase.co',anonKey:'synthetic',code},emptyData(),true)).rejects.toThrow('Введите код подключения')
    expect(fetch).not.toHaveBeenCalled()
  })
  it('does not insert or report completion when SELECT returns no row without explicit create', async () => {
    const methods:string[]=[]
    vi.stubGlobal('fetch', vi.fn(async (_input:RequestInfo|URL,init?:RequestInit)=>{
      methods.push(init?.method ?? 'GET')
      return new Response('[]',{status:200,headers:{'Content-Type':'application/json'}})
    }))
    await expect(syncAll({url:'https://brewmate-test.supabase.co',anonKey:'synthetic',code:'legacy arbitrary code'},emptyData())).rejects.toBeInstanceOf(SyncJournalUnavailableError)
    expect(methods).toEqual(['GET'])
  })
  it('still updates an existing journal using a non-BM legacy code',async()=>{
    const code='legacy-code-2024'
    const version='2026-01-01T00:00:00.000Z'
    const methods:string[]=[]
    vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{
      methods.push(init?.method??'GET')
      expect(new Headers(init?.headers).get('x-sync-code')).toBe(code)
      expect(new URL(String(input)).searchParams.get('id')).toBe('eq.'+code)
      return new Response(JSON.stringify(init?.method==='GET'?[{data:emptyData(),updated_at:version}]:[{id:code}]),{status:200,headers:{'Content-Type':'application/json'}})
    }))
    await syncAll({url:'https://brewmate-test.supabase.co',anonKey:'synthetic',code},emptyData())
    expect(methods).toEqual(['GET','PATCH'])
  })
  it('sends x-sync-code on pull and explicitly authorized first insert', async () => {
    const requests: { url: string; method: string; headers: Headers; body: string }[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({
        url: String(input),
        method: init?.method ?? 'GET',
        headers: new Headers(init?.headers),
        body: String(init?.body ?? ''),
      })
      if (init?.method === 'GET') {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response(JSON.stringify([{ id: cfg.code }]), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      })
    }))

    const cfg = {
      url: 'https://brewmate-test.supabase.co',
      anonKey: 'public-test-key',
      code: 'BM-ABCD-EFGH-JKLM',
    }

    await syncAll(cfg, emptyData(), true)

    expect(requests).toHaveLength(2)
    expect(requests[0].method).toBe('GET')
    expect(requests[1].method).toBe('POST')
    for (const request of requests) {
      expect(request.headers.get('x-sync-code')).toBe(cfg.code)
    }
    expect(requests[0].url).toContain('id=eq.BM-ABCD-EFGH-JKLM')
    expect(requests[1].body).toContain('"id":"BM-ABCD-EFGH-JKLM"')
  })
})


const syncRecipe = (id: string): Recipe => ({
  id, title: id, method: 'v60', doseG: 15, waterG: 250, tempC: 92,
  steps: [], createdAt: 1, updatedAt: 1,
})

const syncDataWith = (...ids: string[]) => ({
  ...emptyData(),
  recipes: ids.map(syncRecipe),
})

describe('syncWithStore optimistic concurrency', () => {
  const baseTime = Date.parse('2026-11-30T10:00:00.000Z')

  it('re-reads and re-merges a concurrent update instead of overwriting it', async () => {
    let current = { data: syncDataWith('base'), updatedAt: '2026-11-30T10:00:00.000Z' }
    let updates = 0
    const store = {
      read: async () => current,
      insert: async () => ({ inserted: false, error: { code: '23505', message: 'duplicate' } }),
      update: async (next: { data: Record<string, unknown>; updated_at: string }, expected: string | null) => {
        updates += 1
        if (updates === 1) {
          current = { data: syncDataWith('base', 'other-device'), updatedAt: '2026-11-30T10:00:00.001Z' }
          return { updated: false }
        }
        if (current.updatedAt !== expected) return { updated: false }
        current = { data: next.data as ReturnType<typeof syncDataWith>, updatedAt: next.updated_at }
        return { updated: true }
      },
    }

    const result = await syncWithStore('BM-CODE', syncDataWith('this-device'), store, () => baseTime)

    expect(result.recipes.map(item => item.id).sort()).toEqual(['base', 'other-device', 'this-device'])
    expect((current.data as ReturnType<typeof syncDataWith>).recipes.map(item => item.id).sort())
      .toEqual(['base', 'other-device', 'this-device'])
    expect(updates).toBe(2)
  })

  it('recovers from two devices racing to create the first sync row', async () => {
    let current: { data: unknown; updatedAt: string | null } | null = null
    let inserts = 0
    let updates = 0
    const store = {
      read: async () => current,
      insert: async (next: { data: Record<string, unknown>; updated_at: string }) => {
        inserts += 1
        if (inserts === 1) {
          current = { data: syncDataWith('other-device'), updatedAt: '2026-11-30T10:00:00.001Z' }
          return { inserted: false, error: { code: '23505', message: 'duplicate key' } }
        }
        current = { data: next.data, updatedAt: next.updated_at }
        return { inserted: true }
      },
      update: async (next: { data: Record<string, unknown>; updated_at: string }, expected: string | null) => {
        updates += 1
        if (!current || current.updatedAt !== expected) return { updated: false }
        current = { data: next.data, updatedAt: next.updated_at }
        return { updated: true }
      },
    }

    const result = await syncWithStore('BM-CODE', syncDataWith('this-device'), store, () => baseTime, true)

    expect(result.recipes.map(item => item.id).sort()).toEqual(['other-device', 'this-device'])
    expect(inserts).toBe(1)
    expect(updates).toBe(1)
  })

  it.each([false,true])('does not recreate an observed row that disappears during CAS (initial create consent %s)', async allowCreate => {
    let current: {data:unknown;updatedAt:string}|null={data:syncDataWith('remote'),updatedAt:new Date(baseTime).toISOString()}
    const insert=vi.fn(async()=>({inserted:true}))
    const update=vi.fn(async()=>{current=null;return {updated:false}})
    const store={read:async()=>current,insert,update}
    await expect(syncWithStore('legacy arbitrary code',syncDataWith('local'),store,()=>baseTime,allowCreate)).rejects.toBeInstanceOf(SyncJournalUnavailableError)
    expect(update).toHaveBeenCalledTimes(1)
    expect(insert).not.toHaveBeenCalled()
  })

  it('consumes create consent after one duplicate INSERT, even if the winner remains hidden',async()=>{
    const read=vi.fn(async()=>null)
    const insert=vi.fn(async()=>({inserted:false,error:{code:'23505',message:'duplicate key'}}))
    const update=vi.fn(async()=>({updated:true}))
    await expect(syncWithStore('code',syncDataWith('local'),{read,insert,update},()=>baseTime,true)).rejects.toThrow(/права SELECT/)
    expect(read).toHaveBeenCalledTimes(2)
    expect(insert).toHaveBeenCalledTimes(1)
    expect(update).not.toHaveBeenCalled()
  })

  it('retries a lost create response by ordinary read/PATCH, not a second INSERT',async()=>{
    let current:{data:unknown;updatedAt:string}|null=null
    const insert=vi.fn(async(next:{data:Record<string,unknown>;updated_at:string})=>{
      current={data:next.data,updatedAt:next.updated_at}
      throw new Error('synthetic response lost after commit')
    })
    const update=vi.fn(async(next:{data:Record<string,unknown>;updated_at:string},version:string|null)=>{
      if(current?.updatedAt!==version)return {updated:false}
      current={data:next.data,updatedAt:next.updated_at}
      return {updated:true}
    })
    const store={read:async()=>current,insert,update}
    await expect(syncWithStore('code',syncDataWith('first-device'),store,()=>baseTime,true)).rejects.toThrow('synthetic response lost')
    const retry=await syncWithStore('code',syncDataWith('first-device','new-local'),store,()=>baseTime)
    expect(retry.recipes.map(row=>row.id).sort()).toEqual(['first-device','new-local'])
    expect(insert).toHaveBeenCalledTimes(1)
    expect(update).toHaveBeenCalledTimes(1)
  })

  it('stops after bounded conflicts instead of claiming a successful sync', async () => {
    let current = { data: syncDataWith('base'), updatedAt: '2026-11-30T10:00:00.000Z' }
    let updates = 0
    const store = {
      read: async () => current,
      insert: async () => ({ inserted: false, error: { code: '23505', message: 'duplicate' } }),
      update: async () => {
        updates += 1
        current = { data: syncDataWith('base'), updatedAt: new Date(baseTime + updates).toISOString() }
        return { updated: false }
      },
    }

    await expect(syncWithStore('BM-CODE', syncDataWith('local'), store, () => baseTime))
      .rejects.toThrow('конфликт синхронизации')
    expect(updates).toBe(5)
  })

  it('reports an unchanged row when the conditional update cannot write it', async () => {
    const current = { data: syncDataWith('base'), updatedAt: '2026-11-30T10:00:00.000Z' }
    const store = {
      read: async () => current,
      insert: async () => ({ inserted: false, error: { code: '23505', message: 'duplicate' } }),
      update: async () => ({ updated: false }),
    }

    await expect(syncWithStore('BM-CODE', syncDataWith('local'), store, () => baseTime))
      .rejects.toThrow(/проверьте права UPDATE/i)
  })

  it('handles a legacy row with a null updated_at token', async () => {
    let current: { data: unknown; updatedAt: string | null } = { data: syncDataWith('base'), updatedAt: null }
    let expectedToken: string | null | undefined
    const store = {
      read: async () => current,
      insert: async () => ({ inserted: false, error: { code: '23505', message: 'duplicate' } }),
      update: async (next: { data: Record<string, unknown>; updated_at: string }, expected: string | null) => {
        expectedToken = expected
        if (current.updatedAt !== expected) return { updated: false }
        current = { data: next.data, updatedAt: next.updated_at }
        return { updated: true }
      },
    }

    await syncWithStore('BM-CODE', syncDataWith('local'), store, () => baseTime)

    expect(expectedToken).toBeNull()
    expect(Date.parse(current.updatedAt!)).toBeGreaterThan(baseTime - 1)
  })

  it('syncs a winning tombstone instead of blocking deletion of a future-provenance log', async () => {
    const fixedNow = Date.parse('2026-11-30T10:00:00.000Z')
    const baseLog = {
      id: 'opaque-delete-sync', title: 'V60', method: 'v60', doseG: 15, waterG: 250,
      tempC: 93, steps: [], startedAt: 1, durationS: 120, createdAt: 1,
    } as BrewLog
    const remoteFuture = {
      ...baseLog,
      updatedAt: 20,
      provenance: { version: 2, fields: { notes: { kind: 'verified_review', proof: 'opaque' } } },
    } as unknown as BrewLog
    const remoteData = { ...emptyData(), logs: [remoteFuture] }
    let updateCalls = 0
    let written: Record<string, unknown> | undefined
    const store = {
      read: async () => ({ data: remoteData, updatedAt: '2026-11-30T10:00:00.000Z' }),
      insert: async () => ({ inserted: false }),
      update: async (next: { data: Record<string, unknown>; updated_at: string }) => {
        updateCalls += 1
        written = next.data
        return { updated: true }
      },
    }
    const local = {
      ...emptyData(),
      logs: [{ ...baseLog, updatedAt: 15 }],
      deleted: { 'opaque-delete-sync': 30 },
    }

    const result = await syncWithStore('BM-CODE', local, store, () => fixedNow)

    expect(result.logs).toEqual([])
    expect(updateCalls).toBe(1)
    expect(written).toBeDefined()
    const payload = written as Record<string, unknown>
    expect(payload.logs as unknown[]).toEqual([])
    expect((payload.deleted as Record<string, number>)['opaque-delete-sync']).toBe(30)
  })


})


describe('syncWithStore server error handling', () => {
  const baseTime = Date.parse('2026-11-30T10:00:00.000Z')

  it('retries a CAS conflict reported by the server instead of failing', async () => {
    let current = { data: syncDataWith('base'), updatedAt: '2026-11-30T10:00:00.000Z' }
    let updates = 0
    const store = {
      read: async () => current,
      insert: async () => ({ inserted: false, error: { code: '23505', message: 'duplicate' } }),
      update: async (next: { data: Record<string, unknown>; updated_at: string }, expected: string | null) => {
        updates += 1
        if (updates === 1) {
          current = { data: syncDataWith('base', 'other-device'), updatedAt: '2026-11-30T10:00:00.001Z' }
          return { updated: false, error: { code: 'P0001', message: 'SYNC_CAS_CONFLICT: the sync version changed' } }
        }
        if (current.updatedAt !== expected) return { updated: false }
        current = { data: next.data as ReturnType<typeof syncDataWith>, updatedAt: next.updated_at }
        return { updated: true }
      },
    }

    const result = await syncWithStore('BM-CODE', syncDataWith('this-device'), store, () => baseTime)

    expect(result.recipes.map(item => item.id).sort()).toEqual(['base', 'other-device', 'this-device'])
    expect(updates).toBe(2)
  })

  it('localizes an upgrade-required error without leaking the server marker', async () => {
    const current = { data: syncDataWith('base'), updatedAt: '2026-11-30T10:00:00.000Z' }
    const store = {
      read: async () => current,
      insert: async () => ({ inserted: false, error: { code: '23505', message: 'duplicate' } }),
      update: async () => ({
        updated: false,
        error: { code: 'P0001', message: 'SYNC_CLIENT_UPGRADE_REQUIRED: reload BrewMate before syncing' },
      }),
    }

    const caught = await syncWithStore('BM-CODE', syncDataWith('local'), store, () => baseTime)
      .catch((e: unknown) => e)
    expect(caught).toBeInstanceOf(Error)
    const error = caught as Error

    expect(error).toBeInstanceOf(Error)
    expect(error.message).not.toContain('SYNC_CLIENT_UPGRADE_REQUIRED')
    expect(error.message).not.toContain('reload BrewMate')
    expect(error.message).toMatch(/обнов|версию/i)
  })

  it('does not expose a raw SQL permission error to the user', async () => {
    const current = { data: syncDataWith('base'), updatedAt: '2026-11-30T10:00:00.000Z' }
    const store = {
      read: async () => current,
      insert: async () => ({ inserted: false, error: { code: '23505', message: 'duplicate' } }),
      update: async () => ({
        updated: false,
        error: { code: '42501', message: 'permission denied for table sync' },
      }),
    }

    const caught = await syncWithStore('BM-CODE', syncDataWith('local'), store, () => baseTime)
      .catch((e: unknown) => e)
    expect(caught).toBeInstanceOf(Error)
    const error = caught as Error

    expect(error.message).not.toContain('permission denied')
    expect(error.message).not.toContain('table sync')
    expect(error.message).toMatch(/права|прав/i)
  })

  it('localizes an upgrade-required error before the first row is created', async () => {
    const store = {
      read: async () => null,
      insert: async () => ({
        inserted: false,
        error: { code: 'P0001', message: 'SYNC_CLIENT_UPGRADE_REQUIRED: reload BrewMate before syncing' },
      }),
      update: async () => ({ updated: false }),
    }

    const caught = await syncWithStore('BM-CODE', syncDataWith('local'), store, () => baseTime, true)
      .catch((e: unknown) => e)
    expect(caught).toBeInstanceOf(Error)
    const error = caught as Error

    expect(error.message).not.toContain('SYNC_CLIENT_UPGRADE_REQUIRED')
    expect(error.message).toMatch(/обнов|версию/i)
  })
})

describe('syncAll compare-and-swap requests', () => {
  it('uses PATCH constrained by the version read from the server', async () => {
    const requests: { url: string; method: string; headers: Headers; body: string }[] = []
    const version = '2026-11-30T10:00:00.000Z'
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({
        url: String(input),
        method: init?.method ?? 'GET',
        headers: new Headers(init?.headers),
        body: String(init?.body ?? ''),
      })
      if (init?.method === 'GET') {
        return new Response(JSON.stringify([{ data: emptyData(), updated_at: version }]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response(JSON.stringify([{ id: 'BM-ABCD-EFGH-JKLM' }]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }))

    const cfg = {
      url: 'https://brewmate-test.supabase.co',
      anonKey: 'public-test-key',
      code: 'BM-ABCD-EFGH-JKLM',
    }

    await syncAll(cfg, emptyData())

    expect(requests.map(request => request.method)).toEqual(['GET', 'PATCH'])
    expect(requests[0].headers.get('x-sync-code')).toBe(cfg.code)
    expect(requests[1].headers.get('x-sync-code')).toBe(cfg.code)
    expect(requests[0].headers.get('x-sync-expected-updated-at')).toBeNull()
    expect(requests[1].headers.get('x-sync-expected-updated-at')).toBe(version)
    expect(new URL(requests[1].url).searchParams.get('updated_at')).toBe('eq.' + version)
    expect(requests[1].body).toContain('updated_at')
  })

  it('uses IS NULL to compare-and-swap a legacy row without updated_at', async () => {
    const requests: { url: string; method: string; headers: Headers; body: string }[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({
        url: String(input),
        method: init?.method ?? 'GET',
        headers: new Headers(init?.headers),
        body: String(init?.body ?? ''),
      })
      if (init?.method === 'GET') {
        return new Response(JSON.stringify([{ data: emptyData(), updated_at: null }]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response(JSON.stringify([{ id: 'BM-ABCD-EFGH-JKLM' }]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }))

    const cfg = {
      url: 'https://brewmate-test.supabase.co',
      anonKey: 'public-test-key',
      code: 'BM-ABCD-EFGH-JKLM',
    }

    await syncAll(cfg, emptyData())

    expect(requests[1].method).toBe('PATCH')
    expect(requests[1].headers.get('x-sync-expected-updated-at')).toBe('__NULL__')
    expect(new URL(requests[1].url).searchParams.get('updated_at')).toBe('is.null')
  })
  it('does not write a stale local BrewLog over a conflicting remote future-provenance record', async () => {
    const fixedNow = Date.parse('2026-11-30T10:00:00.000Z')
    const baseLog = {
      id: 'opaque-log', title: 'V60', method: 'v60', doseG: 15, waterG: 250,
      tempC: 93, steps: [], startedAt: 1, durationS: 120, createdAt: 1,
    } as BrewLog
    const remoteLog = {
      ...baseLog, updatedAt: 20, notes: 'newer client edit',
      provenance: {
        version: 2,
        fields: { notes: { kind: 'verified_review', proof: 'opaque' } },
        verification: { algorithm: 'future-v2', signature: 'opaque' },
      },
    } as unknown as BrewLog
    const localLog = { ...baseLog, updatedAt: 30, notes: 'offline legacy edit' } as BrewLog
    const remoteData = { ...emptyData(), logs: [remoteLog] }
    let updateCalls = 0

    const store = {
      read: async () => ({ data: remoteData, updatedAt: '2026-11-30T10:00:00.000Z' }),
      insert: async () => ({ inserted: false }),
      update: async () => {
        updateCalls += 1
        return { updated: true }
      },
    }

    await expect(syncWithStore('BM-CODE', { ...emptyData(), logs: [localLog] }, store, () => fixedNow))
      .rejects.toThrow(/provenance неизвестной версии/)
    expect(updateCalls).toBe(0)
    expect(remoteData.logs[0]).toEqual(remoteLog)
  })

  it('does not write a stale local BrewLog over opaque future point evidence', async () => {
    const fixedNow = Date.parse('2026-11-30T10:00:00.000Z')
    const baseLog = {
      id: 'opaque-evidence-log', title: 'V60', method: 'v60', doseG: 15, waterG: 250,
      tempC: 93, steps: [], startedAt: 1, durationS: 120, createdAt: 1,
    } as BrewLog
    const remoteLog = {
      ...baseLog, updatedAt: 20,
      curve: [{
        t: 120, g: 240,
        evidence: { version: 2, kind: 'verified_scale_reading', payload: { proof: 'opaque' } },
      }],
    } as unknown as BrewLog
    const localLog = {
      ...baseLog, updatedAt: 30, notes: 'offline legacy edit',
      curve: [{ t: 120, g: 240 }],
    } as BrewLog
    const remoteData = { ...emptyData(), logs: [remoteLog] }
    let updateCalls = 0

    const store = {
      read: async () => ({ data: remoteData, updatedAt: '2026-11-30T10:00:00.000Z' }),
      insert: async () => ({ inserted: false }),
      update: async () => {
        updateCalls += 1
        return { updated: true }
      },
    }

    await expect(syncWithStore('BM-CODE', { ...emptyData(), logs: [localLog] }, store, () => fixedNow))
      .rejects.toThrow(/provenance неизвестной версии/)
    expect(updateCalls).toBe(0)
    expect(remoteData.logs[0]).toEqual(remoteLog)
  })



})


describe('syncWithStore preserves opaque evidence before curve sanitization (#127)', () => {
  const fixedNow = Date.parse('2026-11-30T10:00:00.000Z')
  const baseLog: BrewLog = {
    id: 'opaque-malformed-curve', title: 'V60', method: 'v60',
    doseG: 15, waterG: 250, tempC: 93, steps: [],
    startedAt: 1, durationS: 120, createdAt: 1, updatedAt: 10,
  }
  const opaque = { version: 2, kind: 'future', proof: 'opaque-test-payload' }
  const remoteWith = (t: unknown, g: unknown, evidence?: unknown) => ({
    ...emptyData(),
    logs: [{
      ...baseLog,
      curve: [{ t: 0, g: 0 }, { t, g, evidence }],
    }],
  })
  const storeFor = (data: unknown) => ({
    read: async () => ({ data, updatedAt: new Date(fixedNow).toISOString() }),
    insert: vi.fn(async () => ({ inserted: true })),
    update: vi.fn(async () => ({ updated: true })),
  })

  it.each([true, false])('does not write a lossy payload (local duplicate: %s)', async (duplicate) => {
    const remote = remoteWith(null, 240, opaque)
    const store = storeFor(remote)
    const local = {
      ...emptyData(),
      logs: duplicate ? [{ ...baseLog, updatedAt: 20, notes: 'local edit', curve: [{ t: 0, g: 0 }] }] : [],
    }
    await expect(syncWithStore('BM-CODE', local, store, () => fixedNow))
      .rejects.toThrow(/provenance неизвестной версии/)
    expect(store.update).not.toHaveBeenCalled()
    expect(store.insert).not.toHaveBeenCalled()
    expect(remote.logs[0].curve[1].evidence).toEqual(opaque)
  })

  it.each([null, 42, undefined])('rejects opaque evidence on a filtered record ID %s', async id => {
    for (const t of [null, 120]) {
      const remote = remoteWith(t, 240, opaque)
      const store = storeFor({ ...remote, logs: [{ ...remote.logs[0], id }] })
      // Even a marker for a coerced ID must not authorize deletion.
      const local = { ...emptyData(), deleted: { [String(id)]: 30 } }
      await expect(syncWithStore('BM-CODE', local, store, () => fixedNow))
        .rejects.toThrow(/provenance неизвестной версии/)
      expect(store.update).not.toHaveBeenCalled()
      expect(store.insert).not.toHaveBeenCalled()
    }
  })

  it('rejects opaque log-level provenance on an invalid-ID record', async () => {
    const store = storeFor({ ...emptyData(), logs: [{ ...baseLog, id: null, provenance: opaque }] })
    await expect(syncWithStore('BM-CODE', emptyData(), store, () => fixedNow))
      .rejects.toThrow(/provenance неизвестной версии/)
    expect(store.update).not.toHaveBeenCalled()
    expect(store.insert).not.toHaveBeenCalled()
  })

  it('still filters invalid-ID legacy records without opaque metadata', async () => {
    const store = storeFor({ ...emptyData(), logs: [{ ...baseLog, id: null }] })
    const result = await syncWithStore('BM-CODE', emptyData(), store, () => fixedNow)
    expect(result.logs).toEqual([])
    expect(store.update).toHaveBeenCalledTimes(1)
  })

  it('still sanitizes malformed points without opaque evidence', async () => {
    const store = storeFor(remoteWith(null, 240))
    const result = await syncWithStore('BM-CODE', emptyData(), store, () => fixedNow)
    expect(result.logs[0].curve).toEqual([{ t: 0, g: 0 }])
    expect(store.update).toHaveBeenCalledTimes(1)
  })

  it('preserves valid points with opaque evidence', async () => {
    const store = storeFor(remoteWith(120, 240, opaque))
    const result = await syncWithStore('BM-CODE', emptyData(), store, () => fixedNow)
    expect(result.logs[0].curve?.[1].evidence).toEqual(opaque)
    expect(store.update).toHaveBeenCalledTimes(1)
  })

  it('honors a winning tombstone instead of retaining a deleted record', async () => {
    const store = storeFor(remoteWith(null, 240, opaque))
    const local = { ...emptyData(), deleted: { [baseLog.id]: 30 } }
    const result = await syncWithStore('BM-CODE', local, store, () => fixedNow)
    expect(result.logs).toEqual([])
    expect(result.deleted[baseLog.id]).toBe(30)
    expect(store.update).toHaveBeenCalledTimes(1)
  })

  it('does not let a tombstone hide opaque evidence when a newer log survives', async () => {
    const store = storeFor(remoteWith(120, null, opaque))
    const local = {
      ...emptyData(),
      logs: [{ ...baseLog, updatedAt: 40, notes: 'surviving edit' }],
      deleted: { [baseLog.id]: 30 },
    }
    await expect(syncWithStore('BM-CODE', local, store, () => fixedNow))
      .rejects.toThrow(/provenance неизвестной версии/)
    expect(store.update).not.toHaveBeenCalled()
  })
})

describe('retained raw grind with opaque provenance (#132 M-01)', () => {
  const opaque = { version: 2, fields: { opaque: true } }
  const clean = { setting: '22' }
  const damagedA = { ...clean, grinder: { id: 123 } }
  const damagedB = { ...clean, grinder: { id: 456 } }
  const cases = [
    { local: damagedA, remote: damagedB, label: 'two malformed values' },
    { local: damagedA, remote: clean, label: 'malformed versus valid' },
    { local: clean, remote: damagedA, label: 'valid versus malformed' },
  ]
  for (const { local, remote, label } of cases) {
    it.each([5, 10, 20])('rejects ' + label + ' at remote timestamp %s before any write', async remoteAt => {
      const localData = sanitizeData({ logs: [{ id: 'cup', updatedAt: 10, grind: local, provenance: opaque }] })
      const remoteData = { logs: [{ id: 'cup', updatedAt: remoteAt, grind: remote, provenance: opaque }] }
      const store = {
        read: async () => ({ data: remoteData, updatedAt: '2026-12-01T00:00:00.000Z' }),
        insert: vi.fn(async () => ({ inserted: true })),
        update: vi.fn(async () => ({ updated: true })),
      }
      await expect(syncWithStore('BM-CODE', localData, store)).rejects.toThrow(/provenance неизвестной версии/)
      expect(store.update).not.toHaveBeenCalled()
      expect(store.insert).not.toHaveBeenCalled()
      expect(remoteData.logs[0].grind).toEqual(remote)
    })
  }
})

describe('opaque grind guard (#469) combined with create consent (#485)', () => {
  // A numeric grinder id is dropped by normalizeGrind, so a rewrite would lose it.
  const opaque = () => ({ ...emptyData(), recipes: [{ ...syncRecipe('g'), grind: { setting: '22', grinder: { id: 123 } } } as never] })
  const spyStore = () => ({
    read: vi.fn(async (): Promise<{ data: unknown; updatedAt: string | null } | null> => null),
    insert: vi.fn(async () => ({ inserted: true })),
    update: vi.fn(async () => ({ updated: true })),
  })

  it('fixture is rejected by the real helper', () => {
    expect(hasHiddenRecipeGrindFields(opaque())).toBe(true)
  })
  it('T1: local opaque grind stops before any store call, even with create consent', async () => {
    const store = spyStore()
    await expect(syncWithStore('c', opaque(), store, Date.now, true)).rejects.toThrow('В локальных рецептах есть несовместимые данные помола')
    expect(store.read).not.toHaveBeenCalled()
    expect(store.insert).not.toHaveBeenCalled()
    expect(store.update).not.toHaveBeenCalled()
  })
  it('T2: remote opaque grind stops after one read and leaves the server row untouched', async () => {
    const store = spyStore()
    const data = opaque()
    const before = structuredClone(data)
    store.read.mockResolvedValue({ data, updatedAt: '2026-01-01T00:00:00.000Z' })
    await expect(syncWithStore('c', emptyData(), store, Date.now, true)).rejects.toThrow('На сервере есть несовместимые')
    expect(store.read).toHaveBeenCalledTimes(1)
    expect(store.insert).not.toHaveBeenCalled()
    expect(store.update).not.toHaveBeenCalled()
    expect(data).toEqual(before)
  })
  it('T3: the guard also covers the re-read after a duplicate INSERT', async () => {
    const store = spyStore()
    store.read.mockResolvedValueOnce(null).mockResolvedValue({ data: opaque(), updatedAt: '2026-01-01T00:00:00.000Z' })
    store.insert.mockResolvedValue({ inserted: false, error: { code: '23505', message: 'duplicate' } } as never)
    await expect(syncWithStore('c', emptyData(), store, Date.now, true)).rejects.toThrow('На сервере есть несовместимые')
    expect(store.read).toHaveBeenCalledTimes(2)
    expect(store.insert).toHaveBeenCalledTimes(1)
    expect(store.update).not.toHaveBeenCalled()
  })
  it('T4: clean data with an absent row and no consent still reports unavailable', async () => {
    const store = spyStore()
    await expect(syncWithStore('c', emptyData(), store)).rejects.toBeInstanceOf(SyncJournalUnavailableError)
    expect(store.read).toHaveBeenCalledTimes(1)
    expect(store.insert).not.toHaveBeenCalled()
  })
})

describe('Object.prototype record ids are refused before any write', () => {
  const stored = (data: unknown) => ({ data, updatedAt: '2026-01-01T00:00:00.000Z' })
  const spyStore = (remote: unknown) => ({
    read: vi.fn(async (): Promise<{ data: unknown; updatedAt: string | null } | null> => remote === null ? null : stored(remote)),
    insert: vi.fn(async () => ({ inserted: true })),
    update: vi.fn(async () => ({ updated: true })),
  })
  const bean = (id: string) => ({ id, name: 'QA', createdAt: 100, updatedAt: 100 })
  // JSON.parse keeps "__proto__" as an own key, like real stored and server bytes.
  const shapes = ['constructor', 'toString', '__proto__'].flatMap(id => [
    [id, 'bean', { ...emptyData(), beans: [bean(id)] }],
    [id, 'tombstone', { ...emptyData(), deleted: JSON.parse(`{"${id}":200}`) }],
  ] as [string, string, ReturnType<typeof emptyData>][])

  it.each(shapes)('remote %s %s: no insert/update, row untouched', async (_id, _kind, data) => {
    const store = spyStore(data)
    const before = JSON.stringify(data)
    await expect(syncWithStore('c', emptyData(), store, Date.now, true)).rejects.toThrow('несовместимый идентификатор')
    expect(store.insert).not.toHaveBeenCalled()
    expect(store.update).not.toHaveBeenCalled()
    expect(JSON.stringify(data)).toBe(before)
  })
  it.each(shapes)('local %s %s: no store call, input untouched', async (_id, _kind, data) => {
    const store = spyStore(null)
    const before = JSON.stringify(data)
    await expect(syncWithStore('c', data, store, Date.now, true)).rejects.toThrow('несовместимый идентификатор')
    expect(store.read).not.toHaveBeenCalled()
    expect(store.insert).not.toHaveBeenCalled()
    expect(store.update).not.toHaveBeenCalled()
    expect(JSON.stringify(data)).toBe(before)
  })
  it('also guards the re-read after a duplicate INSERT', async () => {
    const store = spyStore({ ...emptyData(), beans: [bean('constructor')] })
    store.read.mockResolvedValueOnce(null)
    store.insert.mockResolvedValue({ inserted: false, error: { code: '23505', message: 'duplicate' } } as never)
    await expect(syncWithStore('c', emptyData(), store, Date.now, true)).rejects.toThrow('несовместимый идентификатор')
    expect(store.read).toHaveBeenCalledTimes(2)
    expect(store.update).not.toHaveBeenCalled()
  })
  it('keeps an ordinary id and tombstone syncing', async () => {
    const store = spyStore({ ...emptyData(), beans: [bean('ordinary')], deleted: { gone: 200 } })
    const merged = await syncWithStore('c', emptyData(), store)
    expect(merged.beans.map(b => b.id)).toEqual(['ordinary'])
    expect(merged.deleted).toEqual({ gone: 200 })
    expect(store.update).toHaveBeenCalledTimes(1)
  })
})

describe('connection change while reading the journal', () => {
  it.each([false, true])('rechecks the connection before writing, create=%s', async allowCreate => {
    const methods: string[] = []
    let current = true
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      methods.push(init?.method ?? 'GET')
      current = false
      return new Response(JSON.stringify(allowCreate ? [] : [{ data: emptyData(), updated_at: '2026-01-01T00:00:00.000Z' }]), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      })
    }))
    await expect(syncAll({ url: 'https://brewmate-test.supabase.co', anonKey: 'synthetic', code: 'local-fixture' },
      emptyData(), allowCreate, () => { if (!current) throw new Error('connection changed') })).rejects.toThrow('connection changed')
    expect(methods).toEqual(['GET'])
  })
})
