import { describe, expect, it, vi } from 'vitest'
import type { BrewLog } from '../types'
import { parseBackupJson } from '../backup'
import { createBrewLogProvenance } from './provenance'
import { repeatPlanFromLog } from './repeatPlan'
import { brewObservationKey } from './brewObservation'
import { decisionKey, sourceKey } from './cupDecision'
import { canonicalOutcomeWitness, planOutcomeSave } from './temperatureOutcome'
import { captureOutcomeSection, captureOutcomeSnapshot, classifyOutcomeEntry, commitTemperatureOutcomeRestore,
  outcomeFileSnapshot, outcomeRestoreBaselineMatches, parseOutcomeBackupJson, planTemperatureOutcomeRestore,
  projectOutcomeDependencies, storedOutcomeRaw, wrapOutcomeBackupJson, type OutcomeSection } from './backupTemperatureOutcomes'

const LOGS='brewmate.logs.v1', DELETED='brewmate.deleted.v1', GRINDER='brewmate.grinder.v1'
const grinder={id:'comandante-c40',label:'Своя',profileId:'11111111-1111-4111-8111-111111111111'}
const water={name:'Своя',gh:60,alkalinity:40,tds:100}
const profile=JSON.stringify({grinder,calibration:{}})
function cup(id:string,tempC:number,createdAt:number):BrewLog{
  const log:BrewLog={id,recipeId:'r-'+id,title:'V60',method:'v60',beanId:'bean',beanRoastDate:'2026-12-01',
    doseG:15,waterG:250,tempC,grind:{grinder,setting:'22'},waterSnapshot:water,waterPlan:water,
    steps:[{duration:45,pourTo:45},{duration:60,pourTo:150},{duration:60,pourTo:250}],
    createdAt,updatedAt:createdAt,startedAt:createdAt-165000,durationS:165,notes:'PRIVATE'}
  return {...log,provenance:createBrewLogProvenance(log,createdAt)}
}
const a=cup('a',93,1700000000000),b=cup('b',92,a.createdAt+166000),c=cup('c',93,a.createdAt+400000),d=cup('d',92,c.createdAt+166000)
const anchor=(v:BrewLog)=>({logId:v.id,createdAt:v.createdAt,startedAt:v.startedAt})
const link=(v:BrewLog)=>JSON.stringify([v.id,v.createdAt])
const snapshot=(logs=[a,b,c,d],deleted={})=>new Map([[LOGS,JSON.stringify(logs)],[DELETED,JSON.stringify(deleted)],[GRINDER,profile],
  [sourceKey(b.recipeId!),link(a)],[sourceKey(d.recipeId!),link(c)]])
const crypto=globalThis.crypto.subtle
async function entry(source=a,child=b,lifecycle:'active'|'dormant'|'archived'='active'){
  const basis={pair:{source:anchor(source),child:anchor(child),goal:'bitter' as const},
    answers:{flow:'normal' as const,finish:null,pourCount:null,pouringDurationS:null},sourceRow:JSON.stringify(source),childRow:JSON.stringify(child),
    sourcePlan:JSON.stringify(repeatPlanFromLog(source)),childPlan:JSON.stringify(repeatPlanFromLog(child)),
    link:link(source),sourceDecision:null,childDecision:null,sourceObservation:null,childObservation:null}
  expect(canonicalOutcomeWitness(basis)).toBeTruthy()
  const prepared=await planOutcomeSave({basis,result:'better',confirmed:true,recordedAt:child.createdAt+1,expectedRaw:null},crypto)
  if(prepared.kind!=='write')throw Error('kernel')
  return {key:prepared.key,raw:storedOutcomeRaw(prepared.raw,lifecycle)}
}
const section=(active:Awaited<ReturnType<typeof entry>>[]=[],archived:typeof active=[],recovery:typeof active=[]):OutcomeSection=>({version:1,active,archived,recovery})
const legacy=JSON.stringify({app:'brewmate',version:1,logs:[a,b,c,d],deleted:{},recipes:[a,b,c,d].map(row=>({...row,id:row.recipeId})),
  grinderProfile:{grinder,calibration:{}},personal:{version:1,decisions:[],trialSources:[{recipeId:b.recipeId,logId:a.id,logCreatedAt:a.createdAt},{recipeId:d.recipeId,logId:c.id,logCreatedAt:c.createdAt}],cva:[]}})
function fake(initial:Map<string,string>){
  const values=new Map(initial)
  return {values,store:{get length(){return values.size},key:(i:number)=>[...values.keys()][i]??null,getItem:(k:string)=>values.get(k)??null,
    setItem:vi.fn((k:string,v:string)=>{values.set(k,v)})}}
}
describe('protected V3 outcome adapter (unwired)',()=>{
  it('only emits V3 with actual section; old exact reader rejects it; new parser retains old V1/V2',async()=>{
    expect(wrapOutcomeBackupJson(legacy,undefined)).toBe(legacy)
    expect(parseOutcomeBackupJson(legacy).core).toEqual(parseBackupJson(legacy))
    const v1=JSON.stringify({app:'brewmate-measurements-backup',version:1,data:JSON.parse(legacy)})
    expect(parseOutcomeBackupJson(v1).core).toEqual(parseBackupJson(v1))
    const aa=await entry()
    const archivedObservation={key:'brewmate.observation.v1.'+JSON.stringify(['old',100,10]),raw:JSON.stringify({version:1,source:'user_reported',recordedAtMs:200,
      cup:{logId:'old',createdAt:100,startedAt:10},context:{method:'v60',recipeId:null,durationS:null,durationSource:null},answers:null})}
    const v2=JSON.stringify({app:'brewmate-measurements-backup',version:2,data:{...JSON.parse(legacy),deleted:{old:100},
      brewObservations:{version:1,active:[],archived:[archivedObservation],recovery:[]}}})
    expect(parseOutcomeBackupJson(v2).core).toEqual(parseBackupJson(v2))
    expect(parseOutcomeBackupJson(wrapOutcomeBackupJson(v2,section([aa]))).core).toEqual(parseBackupJson(v2))
    const v3=wrapOutcomeBackupJson(legacy,section([aa]))
    expect(JSON.parse(v3).version).toBe(3)
    expect(()=>parseBackupJson(v3)).toThrow(/формат|Формат/)
    const parsed=parseOutcomeBackupJson(v3)
    expect(parsed.outcomes).toEqual(section([aa]))
    const input=outcomeFileSnapshot(parsed.core)
    expect(await classifyOutcomeEntry(aa,input,crypto)).toBe('active')
    const duplicate=JSON.parse(legacy)
    duplicate.personal.trialSources.push(duplicate.personal.trialSources[0])
    expect(()=>outcomeFileSnapshot(duplicate)).toThrow()
    const opaque=JSON.parse(legacy)
    opaque.personal.trialSources[0].future=true
    expect(()=>outcomeFileSnapshot(opaque)).toThrow()
  })
  it('accepts exact decision and clear shapes separately, rejects swapped or ambiguous classification',()=>{
    const exact=JSON.parse(legacy)
    exact.personal.decisions=[{logId:a.id,logCreatedAt:a.createdAt,decision:'Повторить'}]
    exact.personal.clearedDecisions=[{logId:b.id,logCreatedAt:b.createdAt}]
    const proof=outcomeFileSnapshot(exact)
    expect(proof.get(decisionKey(a))).toBe('Повторить')
    expect(proof.get(decisionKey(b))).toBe('__brewmate_cleared__')
    const clearWithDecision=JSON.parse(JSON.stringify(exact))
    clearWithDecision.personal.clearedDecisions[0].decision='Повторить'
    expect(()=>outcomeFileSnapshot(clearWithDecision)).toThrow()
    clearWithDecision.personal.clearedDecisions[0].decision='good'
    expect(()=>outcomeFileSnapshot(clearWithDecision)).toThrow()
    const decisionWithoutValue=JSON.parse(JSON.stringify(exact))
    delete decisionWithoutValue.personal.decisions[0].decision
    expect(()=>outcomeFileSnapshot(decisionWithoutValue)).toThrow()
    const conflict=JSON.parse(JSON.stringify(exact))
    conflict.personal.clearedDecisions=[{logId:a.id,logCreatedAt:a.createdAt}]
    expect(()=>outcomeFileSnapshot(conflict)).toThrow()
    const opaqueDecision=JSON.parse(JSON.stringify(exact))
    opaqueDecision.personal.decisions[0].future=true
    expect(()=>outcomeFileSnapshot(opaqueDecision)).toThrow()
  })
  it('exports combined V2 observation and V3 outcome recovery raw bytes without making either importable',async()=>{
    const aa=await entry()
    const oldRecovery={key:'brewmate.observation.v2.unknown',raw:'  {"future":1e400}\n'}
    const legacyRecovery=JSON.stringify({app:'brewmate-measurements-backup',version:2,data:{...JSON.parse(legacy),
      brewObservations:{version:1,active:[],archived:[],recovery:[oldRecovery]}}})
    expect(()=>parseBackupJson(legacyRecovery)).toThrow()
    expect(wrapOutcomeBackupJson(legacyRecovery,undefined)).toBe(legacyRecovery)
    const v3=wrapOutcomeBackupJson(legacyRecovery,section([aa]))
    expect(JSON.parse(v3).data.brewObservations.recovery).toEqual([oldRecovery])
    expect(JSON.parse(v3).data.temperatureOutcomes).toEqual(section([aa]))
    expect(()=>parseOutcomeBackupJson(v3)).toThrow()
    const malformed=JSON.parse(legacyRecovery);malformed.data.brewObservations.active=[oldRecovery]
    expect(()=>wrapOutcomeBackupJson(JSON.stringify(malformed),section([aa]))).toThrow()
    const local=snapshot();local.set(aa.key,aa.raw)
    expect(await captureOutcomeSection(local,local,crypto,true)).toEqual(section([],[],[aa]))
  })
  it('refuses invalid, duplicate, hidden core or changing key enumeration; never silently empty',()=>{
    for(const length of [undefined,-1,0.5,NaN,Infinity])
      expect(()=>captureOutcomeSnapshot({length:length as number,key:()=>null,getItem:()=>null})).toThrow()
    expect(()=>captureOutcomeSnapshot({length:2,key:()=>LOGS,getItem:()=> '[]'})).toThrow()
    expect(()=>captureOutcomeSnapshot({length:1,key:()=>null,getItem:()=>null})).toThrow()
    expect(()=>captureOutcomeSnapshot({length:0,key:()=>null,getItem:key=>key===LOGS?'[]':null})).toThrow()
    expect(()=>captureOutcomeSnapshot({length:1,key:()=>LOGS,getItem:()=>null})).toThrow()
    let called=0
    expect(()=>captureOutcomeSnapshot({length:1,key:()=>++called===1?LOGS:DELETED,getItem:()=> '[]'})).toThrow()
  })
  it('rejects invalid placement, missing/empty section, duplicate key, unknown wrapper, recovery import',async()=>{
    const aa=await entry()
    const wrap=(value:unknown)=>JSON.stringify({app:'brewmate-measurements-backup',version:3,data:{...JSON.parse(legacy),temperatureOutcomes:value}})
    for(const text of [wrap(section()),wrap(section([aa],[aa])),wrap(section([{...aa,raw:'{"version":2}'}])),
      wrap(section([],[],[{key:aa.key,raw:'opaque'}])),wrap({...section([aa]),version:2}),
      JSON.stringify({...JSON.parse(legacy),temperatureOutcomes:section([aa])}),
      JSON.stringify({app:'brewmate-measurements-backup',version:3,data:JSON.parse(legacy)}),
      wrap(section([aa])).replace('"version":3','"version":3,"version":3')])
      expect(()=>parseOutcomeBackupJson(text)).toThrow()
  })
  it('preserves exact malformed/future bytes in explicit recovery, deletion and sticky lifecycle classified',async()=>{
    const aa=await entry(),dormant=await entry(c,d,'dormant')
    const corrupt={key:'brewmate.temperature-outcome.v2.unknown',raw:'  {"future":1e400}'}
    const local=snapshot();for(const e of [aa,dormant,corrupt])local.set(e.key,e.raw)
    const result=await captureOutcomeSection(local,local,crypto)
    expect(result).toEqual(section([aa],[],[dormant,corrupt]))
    expect(wrapOutcomeBackupJson(legacy,result)).toContain('future')
    expect(await classifyOutcomeEntry(aa,snapshot([a,b,c,d],{a:a.createdAt}),crypto)).toBe('archived')
    expect(await classifyOutcomeEntry(aa,snapshot([a,b,c,d],{b:b.createdAt}),crypto)).toBe('archived')
    expect(await classifyOutcomeEntry(await entry(a,b,'archived'),snapshot(),crypto)).toBe('archived')
    expect(await classifyOutcomeEntry(dormant,snapshot(),crypto)).toBe('recovery')
  })
  it('uses actual retained pair and injected R2 eligibility; not raw hash alone',async()=>{
    const aa=await entry(),good=snapshot()
    expect(await classifyOutcomeEntry(aa,good,crypto)).toBe('active')
    for(const changed of [snapshot([a,{...b,notes:'changed'},c,d]),snapshot([a,{...b,durationS:30},c,d]),
      snapshot([a,b,b,c,d]),snapshot([a,c,d]),snapshot([{...a,createdAt:a.createdAt+1},b,c,d])])
      expect(await classifyOutcomeEntry(aa,changed,crypto)).toBe('recovery')
    const malformed=new Map(good);malformed.set(sourceKey(b.recipeId!),link(c))
    expect(await classifyOutcomeEntry(aa,malformed,crypto)).toBe('recovery')
    malformed.set(sourceKey(b.recipeId!),link(a));malformed.set(decisionKey(b),'bad')
    expect(await classifyOutcomeEntry(aa,malformed,crypto)).toBe('recovery')
    malformed.delete(decisionKey(b))
    const key=brewObservationKey(a)!
    const observation={version:1,source:'user_reported',recordedAtMs:a.createdAt,cup:anchor(a),
      context:{method:a.method,recipeId:a.recipeId,durationS:a.durationS,durationSource:a.provenance?.fields?.durationS??null},answers:null}
    malformed.set(key,JSON.stringify(observation))
    // Missing and explicitly cleared are different raw dependencies, even
    // when both are eligible to confirm R2.
    expect(await classifyOutcomeEntry(aa,malformed,crypto)).toBe('recovery')
    malformed.set(key,'{"version":1,"version":1}')
    expect(await classifyOutcomeEntry(aa,malformed,crypto)).toBe('recovery')
  })
  it('actual projected local-wins sidecar conflicts and old imports cannot orphan/rebind/resurrect',async()=>{
    const aa=await entry(),local=snapshot()
    const wrong=new Map(local);wrong.set(sourceKey(b.recipeId!),link(c))
    expect(()=>projectOutcomeDependencies(wrong,{logs:[a,b,c,d],deleted:{},grinderRaw:profile},{[sourceKey(b.recipeId!)]:link(a)},[])).toThrow()
    const projected=projectOutcomeDependencies(wrong,{logs:[a,b,c,d],deleted:{},grinderRaw:profile},{},[])
    await expect(planTemperatureOutcomeRestore(wrong,projected,section([aa]),crypto,local)).rejects.toThrow()
    // Valid local pair: V1/V2 cannot silently orphan or change its witness.
    local.set(aa.key,aa.raw)
    const changed=new Map(local);changed.set(LOGS,JSON.stringify([{...a,notes:'changed'},b,c,d]))
    await expect(planTemperatureOutcomeRestore(local,changed,undefined,crypto)).rejects.toThrow()
    await expect(planTemperatureOutcomeRestore(changed,local,undefined,crypto)).rejects.toThrow()
    const dead=new Map(local);dead.set(DELETED,JSON.stringify({a:a.createdAt}))
    await expect(planTemperatureOutcomeRestore(dead,local,undefined,crypto)).rejects.toThrow()
    const dormant=await entry(a,b,'dormant');const kept=new Map(local).set(dormant.key,dormant.raw)
    expect((await planTemperatureOutcomeRestore(kept,kept,undefined,crypto)).writes).toEqual([])
    await expect(planTemperatureOutcomeRestore(kept,kept,section([aa]),crypto,snapshot())).rejects.toThrow()
  })
  it('checks both file and projected eligibility, exact raw idempotency, conflicts before all writes',async()=>{
    const aa=await entry(),local=snapshot(),file=outcomeFileSnapshot(JSON.parse(legacy))
    const malformedFile=new Map(file);malformedFile.set(LOGS,JSON.stringify([a,c,d]))
    await expect(planTemperatureOutcomeRestore(local,local,section([aa]),crypto,malformedFile)).rejects.toThrow()
    const planned=await planTemperatureOutcomeRestore(local,local,section([aa]),crypto,file)
    const {store,values}=fake(local)
    expect(outcomeRestoreBaselineMatches(planned,captureOutcomeSnapshot(store))).toBe(true)
    expect(commitTemperatureOutcomeRestore(planned,store)).toEqual({ok:true,written:1,total:1})
    expect(values.get(aa.key)).toBe(aa.raw)
    const duplicate=await planTemperatureOutcomeRestore(values,values,section([aa]),crypto,file)
    expect(duplicate.writes).toEqual([])
    const conflict={key:aa.key,raw:aa.raw+' '}
    await expect(planTemperatureOutcomeRestore(values,values,section([conflict]),crypto,file)).rejects.toThrow()
    values.set(decisionKey(a),'Повторить')
    expect(commitTemperatureOutcomeRestore(duplicate,store)).toEqual({ok:false,written:0,total:0})
  })
  it('file-only archive requires durable tombstone in both source and target; lifecycle-only archive cannot revive',async()=>{
    const aa=await entry(),explicitArchive=await entry(a,b,'archived')
    const local=snapshot(),dead=snapshot([a,b,c,d],{a:a.createdAt})
    const lifecycleOnly=new Map(local).set(explicitArchive.key,explicitArchive.raw)
    expect(await captureOutcomeSection(lifecycleOnly,local,crypto)).toEqual(section([],[],[explicitArchive]))
    expect(await captureOutcomeSection(new Map(dead).set(aa.key,aa.raw),dead,crypto)).toEqual(section([],[aa]))
    await expect(planTemperatureOutcomeRestore(local,local,section([],[explicitArchive]),crypto,local)).rejects.toThrow()
    await expect(planTemperatureOutcomeRestore(local,local,section([],[aa]),crypto,dead)).rejects.toThrow()
    const plan=await planTemperatureOutcomeRestore(local,dead,section([],[aa]),crypto,dead)
    expect(plan.writes).toEqual([])
    await expect(planTemperatureOutcomeRestore(dead,dead,section([aa]),crypto,local)).rejects.toThrow()
  })
  it('partial last-phase writes confirm exact prefix, retry no duplicate after quota failure',async()=>{
    const aa=await entry(),bb=await entry(c,d),local=snapshot(),file=outcomeFileSnapshot(JSON.parse(legacy))
    const plan=await planTemperatureOutcomeRestore(local,local,section([aa,bb]),crypto,file)
    const {store,values}=fake(local)
    store.setItem.mockImplementationOnce((k,v)=>{values.set(k,v)}).mockImplementationOnce(()=>{throw Error('quota')})
    expect(commitTemperatureOutcomeRestore(plan,store)).toEqual({ok:false,written:1,total:2})
    const retry=await planTemperatureOutcomeRestore(values,values,section([aa,bb]),crypto,file)
    expect(commitTemperatureOutcomeRestore(retry,store)).toEqual({ok:true,written:1,total:1})
    expect(values.get(aa.key)).toBe(aa.raw)
    expect(values.get(bb.key)).toBe(bb.raw)
  })
})
