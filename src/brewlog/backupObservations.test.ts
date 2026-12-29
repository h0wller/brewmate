import { describe, expect, it, vi } from 'vitest'
import type { BrewLog } from '../types'
import { createBrewLogProvenance } from './provenance'
import { brewObservationKey, parseBrewObservation } from './brewObservation'
import { captureObservationBackup, readObservationImport, planObservationRestore, assertObservationRestoreUnchanged, commitObservationRestore } from './backupObservations'

const LOGS = 'brewmate.logs.v1', DELETED = 'brewmate.deleted.v1'
function cup(id = 'A', patch: Partial<BrewLog> = {}): BrewLog {
  const row: BrewLog = { id, title:'V60', recipeId:'recipe', method:'v60', doseG:15, waterG:250, tempC:93,
    steps:[{duration:180,pourTo:250}], createdAt:1780000, startedAt:1000000, updatedAt:1780000, durationS:780, ...patch }
  return {...row,provenance:createBrewLogProvenance(row,row.createdAt)}
}
function entry(log: BrewLog, answers: unknown = {flow:'unknown',pourCount:3}) {
  return {key:brewObservationKey(log)!,raw:JSON.stringify({version:1,source:'user_reported',recordedAtMs:1800000,
    cup:{logId:log.id,createdAt:log.createdAt,startedAt:log.startedAt}, context:{method:log.method,recipeId:log.recipeId,
      durationS:log.durationS,durationSource:log.provenance?.fields?.durationS??null},answers},null,2)}
}
function store(logs: BrewLog[] = [], deleted: Record<string,number> = {}) {
  const bytes = new Map([[LOGS,JSON.stringify(logs)],[DELETED,JSON.stringify(deleted)]])
  const io = {get length(){return bytes.size},key:(i:number)=>[...bytes.keys()][i]??null,getItem:(k:string)=>bytes.get(k)??null,
    setItem:vi.fn((k:string,v:string)=>{bytes.set(k,v)})}
  return {bytes,io}
}
const parents = (logs:BrewLog[],deleted:Record<string,number>={})=>({logs,deleted})
const file = (logs:BrewLog[], active:ReturnType<typeof entry>[], archived:ReturnType<typeof entry>[]=[], recovery:ReturnType<typeof entry>[]=[],deleted:Record<string,number>={})=>
  ({...parents(logs,deleted),brewObservations:{version:1,active,archived,recovery}})

describe('brew observation backup: local exact strings, not synced data',()=>{
  it('exports saved/clear strings and unknown answers verbatim, not objects reconstructed from parsing',()=>{
    const a=cup(), b=cup('B'), aa=entry(a), bb=entry(b,null)
    const {bytes,io}=store([a,b])
    for(const e of [aa,bb])bytes.set(e.key,e.raw)
    const backup=captureObservationBackup(io,parents([a,b]))
    expect(backup.section).toEqual({version:1,active:[aa,bb],archived:[],recovery:[]})
    expect(JSON.parse(JSON.stringify(backup.section))).toEqual(backup.section)
    backup.assertUnchanged()
    expect(io.setItem).not.toHaveBeenCalled()
  })
  it('archives covered anchor bytes and preserves corrupt/future/unmatched keys only for recovery',()=>{
    const a=cup(), b=cup('B'), c=cup('C'), aa=entry(a), bb=entry(b), cc=entry(c)
    const {bytes,io}=store([a],{[a.id]:a.createdAt}) // generic merge might still display same ID
    const corrupt={key:'brewmate.observation.v1.corrupt',raw:'{"version":1,"version":2}'}
    const future={key:'brewmate.observation.v2.opaque',raw:'\n{"future":1e400}\n'}
    for(const e of [aa,bb,cc,corrupt,future])bytes.set(e.key,e.raw)
    const backup=captureObservationBackup(io,parents([a],{[a.id]:a.createdAt}))
    expect(backup.section?.active).toEqual([])
    expect(backup.section?.archived).toEqual([aa])
    expect(backup.section?.recovery).toEqual([bb,cc,corrupt,future].sort((a,b)=>a.key<b.key?-1:1))
    expect(()=>readObservationImport({...parents([a],{[a.id]:a.createdAt}),brewObservations:backup.section})).toThrow(/восстановлен/)
  })
  it('does not silently classify a duplicate raw journal or memory export as active',()=>{
    const a=cup(), aa=entry(a)
    const {bytes,io}=store([a])
    bytes.set(aa.key,aa.raw)
    expect(captureObservationBackup(io,parents([a]),true).section?.recovery).toEqual([aa])
    bytes.set(LOGS,JSON.stringify([a]).replace('"id":"A"','"id":"B","id":"A"'))
    expect(captureObservationBackup(io,parents([a])).section?.recovery).toEqual([aa])
    bytes.set(LOGS,JSON.stringify([a]))
    bytes.set(DELETED,'{"A":1,"\\u0041":2}')
    expect(captureObservationBackup(io,parents([a])).section?.recovery).toEqual([aa])
  })
  it('checks key enumeration and raw string witness even if originally empty',()=>{
    const a=cup(), aa=entry(a)
    const {bytes,io}=store([a])
    const backup=captureObservationBackup(io,parents([a]))
    expect(backup.section).toBeUndefined()
    bytes.set(aa.key,aa.raw)
    expect(()=>backup.assertUnchanged()).toThrow(/изменил/)
    const next=captureObservationBackup(io,parents([a]))
    bytes.set(aa.key,aa.raw+' ')
    expect(()=>next.assertUnchanged()).toThrow(/изменил/)
  })
  it('refuses active record without exact incoming live anchor, context, canonical key or valid answers',()=>{
    const a=cup(), aa=entry(a)
    const bad=[file([], [aa]), file([cup('A',{createdAt:1800000})],[aa]), file([cup('A',{durationS:781})],[aa]),
      file([a,a],[aa]),file([a],[{...aa,key:aa.key+' '}]),file([a],[{...aa,raw:aa.raw.replace('"version": 1','"version": 1,"version": 1')}]),
      file([a],[aa],[],[],{A:a.createdAt}),file([a],[entry(a,{flow:'imaginary'})])]
    for(const input of bad) expect(()=>readObservationImport(input)).toThrow()
  })
  it('rejects duplicate key even across sections and does not install archive',()=>{
    const a=cup(), aa=entry(a), b=cup('B'), bb=entry(b)
    expect(()=>readObservationImport(file([a],[aa,aa]))).toThrow(/повтор/)
    expect(()=>readObservationImport(file([a],[aa],[aa]))).toThrow(/повтор/)
    const imported=readObservationImport(file([a],[aa],[bb],[],{B:b.createdAt}))!
    const {io}=store([a],{B:b.createdAt})
    const plan=planObservationRestore(io,imported,parents([a],{B:b.createdAt}))!
    expect(commitObservationRestore(io,plan)).toMatchObject({ok:true,written:1,total:1})
    expect(io.setItem.mock.calls).toEqual([[aa.key,aa.raw]])
  })
  it('does not overwrite local clear with stale saved version and treats exact raw repeat as no-op',()=>{
    const a=cup(), aa=entry(a), clear=entry(a,null)
    const {bytes,io}=store([a])
    bytes.set(clear.key,clear.raw)
    expect(()=>planObservationRestore(io,readObservationImport(file([a],[aa])),parents([a]))).toThrow(/конфликт/)
    const plan=planObservationRestore(io,readObservationImport(file([a],[clear])),parents([a]))!
    expect(commitObservationRestore(io,plan)).toMatchObject({ok:true,written:0,total:0})
    expect(io.setItem).not.toHaveBeenCalled()
    expect(parseBrewObservation(bytes.get(clear.key)!)?.answers).toBeNull()
  })
  it('old backup never deletes local bytes and cannot silently invalidate/revive context',()=>{
    const a=cup(), aa=entry(a), {bytes,io}=store([a])
    bytes.set(aa.key,aa.raw)
    const same=planObservationRestore(io,undefined,parents([a]))!
    expect(commitObservationRestore(io,same).ok).toBe(true)
    const changed=cup('A',{durationS:800})
    expect(()=>planObservationRestore(io,undefined,parents([changed]))).toThrow(/наблюдени/)
    const retired=planObservationRestore(io,undefined,parents([],{A:a.createdAt}))!
    bytes.set(LOGS,'[]'); bytes.set(DELETED,JSON.stringify({A:a.createdAt}))
    expect(commitObservationRestore(io,retired).ok).toBe(true)
    expect(bytes.get(aa.key)).toBe(aa.raw)
    expect(io.setItem).not.toHaveBeenCalled()
  })
  it('quota failure after confirmed first write permits exact no-overwrite retry after reload',()=>{
    const logs=[cup('A'),cup('B'),cup('C')], entries=logs.map(x=>entry(x)),{bytes,io}=store(logs)
    const incoming=readObservationImport(file(logs,entries))!
    const plan=planObservationRestore(io,incoming,parents(logs))!
    assertObservationRestoreUnchanged(io,plan)
    io.setItem.mockImplementationOnce((k,v)=>{bytes.set(k,v)}).mockImplementationOnce(()=>{throw Error('quota')})
    expect(commitObservationRestore(io,plan)).toEqual({ok:false,written:1,total:3})
    expect(bytes.get(entries[0]!.key)).toBe(entries[0]!.raw)
    expect(bytes.get(entries[1]!.key)).toBeUndefined()
    expect(bytes.get(entries[2]!.key)).toBeUndefined()
    const retry=planObservationRestore(io,incoming,parents(logs))!
    expect(commitObservationRestore(io,retry)).toEqual({ok:true,written:2,total:2})
    expect(entries.every(e=>bytes.get(e.key)===e.raw)).toBe(true)
    expect(io.setItem.mock.calls.filter(([k])=>k===entries[0]!.key)).toHaveLength(1)
  })
  it('confirms throw-after-set exact bytes once and rejects changed persisted parent before sidecar writes',()=>{
    const a=cup(), aa=entry(a),{io,bytes}=store([a])
    const incoming=readObservationImport(file([a],[aa]))!
    const plan=planObservationRestore(io,incoming,parents([a]))!
    bytes.set(LOGS,JSON.stringify([cup('A',{durationS:181})]))
    expect(commitObservationRestore(io,plan)).toMatchObject({ok:false,written:0})
    expect(io.setItem).not.toHaveBeenCalled()
    bytes.set(LOGS,JSON.stringify([a]))
    io.setItem.mockImplementationOnce((k,v)=>{bytes.set(k,v);throw Error('lost acknowledgement')})
    expect(commitObservationRestore(io,plan)).toMatchObject({ok:true,written:1})
    expect(io.setItem).toHaveBeenCalledTimes(1)
  })
})
