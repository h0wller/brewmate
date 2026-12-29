import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrewLog } from '../types'
import { createBrewLogProvenance } from './provenance'
import { brewObservationKey, parseBrewObservation, readBrewObservation, saveBrewObservation, type BrewObservationIO } from './brewObservation'

const JOURNAL = 'brewmate.logs.v1'
const DELETED = 'brewmate.deleted.v1'
function cup(patch: Partial<BrewLog> = {}): BrewLog {
  const log: BrewLog = { id: 'A', title: 'V60', recipeId: 'recipe-A', method: 'v60',
    doseG: 15, waterG: 250, tempC: 93, steps: [{duration: 180, pourTo: 250}],
    createdAt: 1780000, startedAt: 1000000, updatedAt: 1780000, durationS: 780, ...patch }
  return { ...log, provenance: createBrewLogProvenance(log, log.createdAt) }
}
const answers = { finish: 'timer-left-running', flow: 'unknown', pourCount: 3, pouringDurationS: 40 } as const
function harness(log = cup()) {
  const rows: { logs: BrewLog[] | null; deleted: Record<string,number> } = { logs: [log], deleted: {} }
  const bytes = new Map<string,string>()
  const writes: [string,string][] = []
  const io: BrewObservationIO = {
    readLogs: () => rows.logs, readDeleted: () => rows.deleted, now: () => 1800000,
    mutate: async operation => operation(),
    store: { getItem: key => bytes.get(key) ?? null,
      setItem: (key,raw) => { writes.push([key,raw]); bytes.set(key,raw) } },
  }
  return { log, rows, bytes, writes, io, key: brewObservationKey(log)! }
}
afterEach(() => vi.unstubAllGlobals())

describe('explicit local brew observation', () => {
  it('saves one exact anchored user report, no journal mutation; reload reads it', async () => {
    const { log, bytes, writes, io, key } = harness()
    const before = JSON.stringify(log)
    expect(key).toBe('brewmate.observation.v1.["A",1780000,1000000]')
    expect(readBrewObservation(log, io)).toEqual({kind:'missing',raw:null})
    expect(writes).toEqual([])
    const saved = await saveBrewObservation(log, null, answers, io)
    expect(saved).toMatchObject({ kind:'saved', record: {
      version:1, source:'user_reported', recordedAtMs:1800000, cup:{logId:'A',createdAt:1780000,startedAt:1000000},
      context:{method:'v60', recipeId:'recipe-A', durationS:780, durationSource:{kind:'timer',clock:'app_wall_clock',capturedAtMs:1780000}},
      answers,
    } })
    expect(writes).toEqual([[key, bytes.get(key)]])
    expect(JSON.stringify(log)).toBe(before)
    expect(readBrewObservation(JSON.parse(before), {...io})).toEqual(saved)
    expect(await saveBrewObservation(log, bytes.get(key)!, answers, io)).toEqual(saved)
    expect(writes).toHaveLength(1)
  })

  it('keeps unspecified values absent, explicit unknown distinct, and refuses numerical zero/NaN', async () => {
    const { log, key, bytes, writes, io } = harness()
    const result = await saveBrewObservation(log,null,{flow:'unknown',pourCount:undefined},io)
    expect(result).toMatchObject({kind:'saved',record:{answers:{flow:'unknown'}}})
    expect(parseBrewObservation(bytes.get(key)!)?.answers).toEqual({flow:'unknown'})
    for (const invalid of [{pourCount:0},{pourCount:1.2},{pouringDurationS:0},{pouringDurationS:NaN},
      {pouringDurationS:Infinity},{flow:'imagined'},{unrecognized:true},{}]) {
      const current = bytes.get(key)
      // Runtime input can be invalid even if form typings are correct.
      expect((await saveBrewObservation(log,current!,invalid as never,io)).kind).toBe('unavailable')
      expect(bytes.get(key)).toBe(current)
    }
    expect(writes).toHaveLength(1)
  })

  it('persisted explicit clear survives absence/stale raw token; no accidental resurrection', async () => {
    const { log, key, bytes, writes, io } = harness()
    await saveBrewObservation(log,null,answers,io)
    const previous = bytes.get(key)!
    io.now = () => 1800100
    expect(await saveBrewObservation(log,previous,null,io)).toMatchObject({kind:'cleared',record:{answers:null}})
    const cleared = bytes.get(key)!
    expect(readBrewObservation(log,io)).toMatchObject({kind:'cleared',raw:cleared})
    expect((await saveBrewObservation(log,null,answers,io)).kind).toBe('unavailable')
    expect((await saveBrewObservation(log,previous,answers,io)).kind).toBe('unavailable')
    expect(bytes.get(key)).toBe(cleared)
    expect(writes).toHaveLength(2)
    expect((await saveBrewObservation(log,cleared,null,io)).kind).toBe('cleared')
    expect(writes).toHaveLength(2)
  })

  it('rejects a second tab using stale bytes even when another report is valid', async () => {
    const { log, key, bytes, writes, io } = harness()
    await saveBrewObservation(log,null,answers,io)
    const viewed = bytes.get(key)!
    io.now = () => 1800200
    await saveBrewObservation(log,viewed,{flow:'slow'},io)
    const changed = bytes.get(key)!
    expect((await saveBrewObservation(log,viewed,{flow:'fast'},io)).kind).toBe('unavailable')
    expect(bytes.get(key)).toBe(changed)
    expect(writes).toHaveLength(2)
  })

  it('keeps a report after unrelated notes/rating, but never silently attaches after source/time change', async () => {
    const { log, rows, key, bytes, writes, io } = harness()
    await saveBrewObservation(log,null,answers,io)
    const raw = bytes.get(key)!
    rows.logs = [{...log,notes:'new note',rating:5,updatedAt:1900000}]
    expect(readBrewObservation(log,io)).toMatchObject({kind:'saved',raw})
    const changedContext = [
      {...log,durationS:180},
      {...log,recipeId:'recipe-B'},
      {...log,method:'hario-switch'},
      {...log,provenance:{...log.provenance!,fields:{...log.provenance!.fields,durationS:{kind:'timer',clock:'app_wall_clock',capturedAtMs:1780001} as const}}},
    ]
    for (const changed of changedContext) {
      rows.logs = [changed]
      expect(readBrewObservation(log,io).kind).toBe('unavailable')
      expect(readBrewObservation(changed,io).kind).toBe('unavailable')
      expect((await saveBrewObservation(changed,raw,{flow:'fast'},io)).kind).toBe('unavailable')
      expect(bytes.get(key)).toBe(raw)
    }
    expect(writes).toHaveLength(1)
  })

  it('same ID replaced = stale original unavailable; new anchor has independent key and does not borrow data', async () => {
    const { log, rows, key, bytes, writes, io } = harness()
    await saveBrewObservation(log,null,answers,io)
    const previous = bytes.get(key)!
    const replacement = cup({createdAt:2000000,startedAt:1220000,updatedAt:2000000})
    rows.logs = [replacement]
    expect(readBrewObservation(log,io).kind).toBe('unavailable')
    expect((await saveBrewObservation(log,previous,null,io)).kind).toBe('unavailable')
    expect(readBrewObservation(replacement,io)).toEqual({kind:'missing',raw:null})
    expect(brewObservationKey(replacement)).not.toBe(key)
    expect((await saveBrewObservation(replacement,null,{flow:'normal'},io)).kind).toBe('saved')
    expect(bytes.get(key)).toBe(previous)
    expect(writes).toHaveLength(2)
  })

  it('fails closed on missing/duplicate parent or deletion marker, invalid identity and inaccessible parent store', async () => {
    const { log, rows, io, writes } = harness()
    for (const logs of [null, [], [log,log]]) {
      rows.logs = logs
      expect(readBrewObservation(log,io).kind).toBe('unavailable')
      expect((await saveBrewObservation(log,null,answers,io)).kind).toBe('unavailable')
    }
    rows.logs = [log]
    for (const deleted of [{ A:1950000 }, { A:NaN }]) {
      rows.deleted = deleted
      expect(readBrewObservation(log,io).kind).toBe('unavailable')
      expect((await saveBrewObservation(log,null,answers,io)).kind).toBe('unavailable')
    }
    rows.deleted = {}
    expect(brewObservationKey({...log,startedAt:NaN})).toBeUndefined()
    expect((await saveBrewObservation({...log,id:''},null,answers,io)).kind).toBe('unavailable')
    io.readLogs = () => { throw new Error('read denied') }
    expect(readBrewObservation(log,io)).toEqual({kind:'unavailable',reason:'read denied'})
    expect((await saveBrewObservation(log,null,answers,io)).kind).toBe('unavailable')
    expect(writes).toEqual([])
  })

  it('retains malformed, ambiguous, unknown-version, opaque and wrong-anchor stored bytes; never overwrites', async () => {
    const { log, key, bytes, writes, io } = harness()
    await saveBrewObservation(log,null,answers,io)
    const raw = bytes.get(key)!
    const v1 = JSON.parse(raw)
    for (const invalid of ['{',raw.replace('"version":1','"version":1,"version":1'),
      JSON.stringify({...v1,version:2}),JSON.stringify({...v1,futureMetadata:'unknown'}),
      JSON.stringify({...v1,answers:{...v1.answers,future:'unknown'}}),
      JSON.stringify({...v1,cup:{...v1.cup,startedAt:123}}),
      JSON.stringify({...v1,answers:{pourCount:0}})]) {
      bytes.set(key,invalid)
      expect(readBrewObservation(log,io).kind).toBe('unavailable')
      expect((await saveBrewObservation(log,invalid,answers,io)).kind).toBe('unavailable')
      expect(bytes.get(key)).toBe(invalid)
    }
    expect(writes).toHaveLength(1)
  })

  it('legacy duration provenance is unknown, not invented; future/malformed provenance prevents save', async () => {
    const legacy = {...cup(),provenance:undefined}
    const { rows, io, writes } = harness(legacy)
    expect(await saveBrewObservation(legacy,null,{flow:'slow'},io)).toMatchObject({kind:'saved',record:{context:{durationSource:null}}})
    for (const provenance of [{version:2},{version:1,fields:{durationS:{kind:'timer',clock:'bad',capturedAtMs:1}}}]) {
      const row = {...legacy,provenance} as unknown as BrewLog
      rows.logs = [row]
      expect(readBrewObservation(row,io).kind).toBe('unavailable')
      expect((await saveBrewObservation(row,null,answers,io)).kind).toBe('unavailable')
    }
    expect(writes).toHaveLength(1)
  })

  it('read failures and unavailable mutation lock refuse write; read remains available without lock', async () => {
    const { log, io, writes } = harness()
    io.mutate = async () => { throw new Error('lock unavailable') }
    expect(readBrewObservation(log,io)).toEqual({kind:'missing',raw:null})
    expect(await saveBrewObservation(log,null,answers,io)).toEqual({kind:'unavailable',reason:'lock unavailable'})
    io.mutate = async operation => operation()
    io.store.getItem = () => { throw new Error('storage denied') }
    expect(readBrewObservation(log,io)).toEqual({kind:'unavailable',reason:'storage denied'})
    expect((await saveBrewObservation(log,null,answers,io)).kind).toBe('unavailable')
    expect(writes).toEqual([])
  })

  it('silent write loss is not confirmed, exception after committed exact bytes is confirmed only by readback', async () => {
    const { log, io, bytes, writes, key } = harness()
    io.store.setItem = () => {}
    expect((await saveBrewObservation(log,null,answers,io)).kind).toBe('unavailable')
    expect(bytes.has(key)).toBe(false)
    io.store.setItem = (key,raw) => { writes.push([key,raw]); bytes.set(key,raw); throw new Error('lost acknowledgement') }
    expect((await saveBrewObservation(log,null,answers,io)).kind).toBe('saved')
    expect(writes).toHaveLength(1)
  })

  it('deletion or replacement while write acknowledgement was pending cannot produce success or reattach', async () => {
    const { log, io, rows, bytes, writes, key } = harness()
    io.store.setItem = (key,raw) => { writes.push([key,raw]); bytes.set(key,raw); rows.deleted = {A:1950000} }
    expect((await saveBrewObservation(log,null,answers,io)).kind).toBe('unavailable')
    expect(readBrewObservation(log,io).kind).toBe('unavailable')
    // Dormant bytes remain associated with original identity, no rollback or second write.
    expect(bytes.has(key)).toBe(true)
    expect(writes).toHaveLength(1)
  })

  it('production entry defaults read raw existing journal and use actual lock gate, only observation key is written', async () => {
    const log = cup()
    const original = JSON.stringify([log])
    const values = new Map([[JOURNAL,original],[DELETED,'{}']])
    const writes: string[] = []
    const requests: string[] = []
    vi.stubGlobal('localStorage', {
      getItem: (key:string) => values.get(key) ?? null,
      setItem: (key:string,value:string) => { writes.push(key); values.set(key,value) },
    })
    vi.stubGlobal('navigator', {locks:{ request: async (name:string, _options:unknown, op:(lock:unknown)=>unknown) => {
      requests.push(name)
      return op({})
    } }})
    expect(readBrewObservation(log)).toEqual({kind:'missing',raw:null})
    expect((await saveBrewObservation(log,null,answers)).kind).toBe('saved')
    expect(requests).toEqual(['brewmate:journal-mutation:v1'])
    expect(writes).toEqual([brewObservationKey(log)])
    expect(values.get(JOURNAL)).toBe(original)
    expect(values.get(DELETED)).toBe('{}')
    vi.stubGlobal('navigator', {})
    expect(readBrewObservation(log).kind).toBe('saved')
    expect((await saveBrewObservation(log,values.get(brewObservationKey(log)!)!,null)).kind).toBe('unavailable')
    expect(writes).toHaveLength(1)
  })
})

it('a deletion marker covering original cup withholds old report even if same anchor LWW-resurfaces', async () => {
  const { log, rows, key, bytes, writes, io } = harness()
  await saveBrewObservation(log,null,answers,io)
  const raw = bytes.get(key)!
  rows.deleted = {A:1950000}
  rows.logs = [{...log,updatedAt:2000000}]
  expect(readBrewObservation(log,io).kind).toBe('unavailable')
  expect((await saveBrewObservation(log,raw,null,io)).kind).toBe('unavailable')
  expect(bytes.get(key)).toBe(raw)
  expect(writes).toHaveLength(1)
  const replacement = cup({createdAt:2100000,startedAt:1320000,updatedAt:2100000})
  rows.logs = [replacement]
  expect(readBrewObservation(replacement,io)).toEqual({kind:'missing',raw:null})
})

it('rejects source mutation while waiting for lock before touching any report key', async () => {
  const { log, rows, writes, io } = harness()
  io.mutate = async operation => {
    Object.assign(log,cup({createdAt:2000000,startedAt:1220000,updatedAt:2000000}))
    rows.logs = [log]
    return operation()
  }
  expect((await saveBrewObservation(log,null,answers,io)).kind).toBe('unavailable')
  expect(writes).toEqual([])
})

it('default IO rejects ambiguous raw tombstone keys and duplicate raw parent members without writes', async () => {
  const log = cup()
  const original = JSON.stringify([log])
  const values = new Map([[JOURNAL,original],[DELETED,'{}']])
  const writes: string[] = []
  vi.stubGlobal('localStorage', {
    getItem: (key:string) => values.get(key) ?? null,
    setItem: (key:string,value:string) => { writes.push(key); values.set(key,value) },
  })
  vi.stubGlobal('navigator', {locks:{ request: async (_name:string, _options:unknown, op:(lock:unknown)=>unknown) => op({}) }})
  const duplicateMarker = '{"A":1950000,"A":0}'
  const duplicateParent = original.replace('"createdAt":1780000','"createdAt":2000000,"createdAt":1780000')
  for (const [journal,markers] of [[original,duplicateMarker], [duplicateParent,'{}']]) {
    values.set(JOURNAL,journal)
    values.set(DELETED,markers)
    expect(readBrewObservation(log).kind).toBe('unavailable')
    expect((await saveBrewObservation(log,null,answers)).kind).toBe('unavailable')
    expect(values.get(JOURNAL)).toBe(journal)
    expect(values.get(DELETED)).toBe(markers)
    expect(writes).toEqual([])
  }
  values.set(JOURNAL,original)
  values.set(DELETED,'{"A":0}')
  expect(readBrewObservation(log)).toEqual({kind:'missing',raw:null})
  expect((await saveBrewObservation(log,null,answers)).kind).toBe('saved')
  expect(writes).toEqual([brewObservationKey(log)])
})
