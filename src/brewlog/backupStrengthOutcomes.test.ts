import {expect,it,vi} from 'vitest'
import type {BrewLog} from '../types'
import {createBrewLogProvenance} from './provenance'
import {repeatPlanFromLog} from './repeatPlan'
import {sourceKey} from './cupDecision'
import {brewObservationKey} from './brewObservation'
import {planOutcomeSave} from './temperatureOutcome'
import {freshStrengthOutcome,planStrengthOutcomeSave,type StrengthPair} from './strengthOutcome'
import {addOutcomeBackupSection,captureOutcomeSection,captureOutcomeSnapshot,classifyOutcomeEntry,
  commitTemperatureOutcomeRestore,outcomeFileSnapshot,outcomeRestoreBaselineMatches,parseOutcomeBackupJson,
  planTemperatureOutcomeRestore,readTemperatureOutcomeBackupFile,recordFor,storedOutcomeRaw,wrapOutcomeBackupJson,type OutcomeSection} from './backupTemperatureOutcomes'

const grinder={id:'timemore-c3-esp',label:'Своя',profileId:'11111111-1111-4111-8111-111111111111'}
const water={name:'Своя',gh:60,alkalinity:30,tds:100}
function cup(id:string,doseG:number,tempC:number,createdAt:number):BrewLog{
  const row:BrewLog={id,recipeId:'recipe-'+id,title:'V60',method:'v60',beanId:'bean',beanRoastDate:'2026-10-10',
    doseG,waterG:250,tempC,grind:{grinder,setting:'24 клика',size:'medium'},waterSnapshot:water,waterPlan:water,
    steps:[{duration:45,pourTo:45},{duration:45,pourTo:150},{duration:90,pourTo:250}],
    createdAt,updatedAt:createdAt,startedAt:createdAt-180000,durationS:180}
  return {...row,provenance:createBrewLogProvenance(row,createdAt)}
}
const s=cup('s',15,93,1700000000000),c=cup('c',14.3,93,s.createdAt+181000)
const a=cup('a',15,93,c.createdAt+181000),b=cup('b',15,92,a.createdAt+181000)
const logs=[b,a,c,s]
const anchor=(v:BrewLog)=>({logId:v.id,createdAt:v.createdAt,startedAt:v.startedAt})
const pair:StrengthPair={source:anchor(s),child:anchor(c),axis:'doseG',goal:'too-strong'}
const link=(v:BrewLog)=>JSON.stringify([v.id,v.createdAt])
const answers={flow:'normal' as const,finish:'with-timer' as const,pourCount:3,pouringDurationS:180}
const crypto=globalThis.crypto.subtle
type Entry={key:string;raw:string}
const observation=(row:BrewLog):Entry=>({key:brewObservationKey(row)!,raw:JSON.stringify({version:1,source:'user_reported',recordedAtMs:row.createdAt,
  cup:anchor(row),context:{method:'v60',recipeId:row.recipeId,durationS:row.durationS,durationSource:row.provenance?.fields?.durationS??null},answers})})
const reports=[observation(s),observation(c)]
const core=(deleted:Record<string,number>={})=>({app:'brewmate',version:1,logs,deleted,recipes:logs.map(row=>({...row,id:row.recipeId})),
  grinderProfile:{grinder,calibration:{}},personal:{version:1,decisions:[],trialSources:[{recipeId:c.recipeId,logId:s.id,logCreatedAt:s.createdAt},
    {recipeId:b.recipeId,logId:a.id,logCreatedAt:a.createdAt}],cva:[]},
  brewObservations:{version:1,active:reports.filter(r=>!deleted[JSON.parse(r.raw).cup.logId]),archived:reports.filter(r=>deleted[JSON.parse(r.raw).cup.logId]),recovery:[]}})
const legacy=(deleted:Record<string,number>={})=>JSON.stringify({app:'brewmate-measurements-backup',version:2,data:core(deleted)})
const baseline=()=>outcomeFileSnapshot(parseOutcomeBackupJson(legacy()).core)
const section=(active:Entry[]=[],archived:Entry[]=[],recovery:Entry[]=[]):OutcomeSection=>({version:1,active,archived,recovery})
async function known(goal:'bitter'|'astringent'):Promise<Entry>{
  const prepared=await planOutcomeSave({basis:{pair:{source:anchor(a),child:anchor(b),goal},sourceRow:JSON.stringify(a),childRow:JSON.stringify(b),
    sourcePlan:JSON.stringify(repeatPlanFromLog(a)),childPlan:JSON.stringify(repeatPlanFromLog(b)),link:link(a),
    sourceDecision:null,childDecision:null,sourceObservation:null,childObservation:null,answers},result:'better',confirmed:true,recordedAt:b.createdAt+1,expectedRaw:null},crypto)
  if(prepared.kind!=='write')throw Error('legacy control')
  return {key:prepared.key,raw:storedOutcomeRaw(prepared.raw,'active')}
}
async function strength(result:'better'|'worse'|'same'|'unknown'='better',lifecycle:'active'|'archived'|'dormant'='active'):Promise<Entry>{
  const map=baseline(),fresh=freshStrengthOutcome(pair,answers,map)
  if(!fresh)throw Error('fresh strength fixture')
  const p=await planStrengthOutcomeSave({pair,answers,confirmed:true,confirmation:fresh.confirmation,result,recordedAt:c.createdAt+1,expectedRaw:null},map,crypto)
  if(p.kind!=='write')throw Error('kernel')
  return {key:p.key,raw:'  '+JSON.stringify({version:1,lifecycle,recordRaw:p.raw},null,2)+'\n'}
}
function fake(initial:ReadonlyMap<string,string>){
  const values=new Map(initial)
  return {values,store:{get length(){return values.size},key:(i:number)=>[...values.keys()][i]??null,getItem:(k:string)=>values.get(k)??null,
    setItem:vi.fn((k:string,v:string)=>{values.set(k,v)})}}
}
const file=(text:string)=>{const bytes=new TextEncoder().encode(text);return {size:bytes.byteLength,arrayBuffer:async()=>bytes.buffer}}
async function restore(text:string,io:ReturnType<typeof fake>){
  const parsed=await readTemperatureOutcomeBackupFile(file(text)),local=captureOutcomeSnapshot(io.store),incoming=outcomeFileSnapshot(parsed.core)
  const plan=await planTemperatureOutcomeRestore(local,local,parsed.outcomes,crypto,incoming)
  return commitTemperatureOutcomeRestore(plan,io.store)
}
const download=(text:string)=>({text,filename:'brewmate-2026-12-29.json',notice:'',recovery:false})
it.each(['better','worse','same','unknown'] as const)('actual mixed V1/V2/V3 %s file import and re-export byte exact, retry',async result=>{
  const v1=await known('bitter'),v2=await known('astringent'),v3=await strength(result)
  const map=baseline(),io=fake(map)
  const text=wrapOutcomeBackupJson(legacy(),section([v1,v2,v3]))
  expect(recordFor(v3)).toBeUndefined() // legacy memory/history consumers unchanged
  expect(await classifyOutcomeEntry(v3,map,crypto)).toBe('active')
  expect(await restore(text,io)).toEqual({ok:true,written:3,total:3})
  for(const entry of [v1,v2,v3])expect(io.values.get(entry.key)).toBe(entry.raw)
  expect(await restore(text,io)).toEqual({ok:true,written:0,total:0})
  expect(io.store.setItem).toHaveBeenCalledTimes(3)
  const exported=await addOutcomeBackupSection(download(legacy()),captureOutcomeSnapshot(io.store),crypto)
  expect(JSON.parse(exported.text).data.temperatureOutcomes).toEqual(section([v1,v2,v3]))
  expect(parseOutcomeBackupJson(exported.text).outcomes).toEqual(section([v1,v2,v3]))
})
it('stale/conflicting/missing/opaque strength retained as recovery; ordinary import refuses before writes',async()=>{
  const v3=await strength(),map=baseline(),local=new Map(map).set(v3.key,v3.raw)
  const changed=new Map(map).set('brewmate.logs.v1',JSON.stringify(logs.map(row=>row.id===s.id?{...row,notes:'later note'}:row)))
  const absent=new Map(map).set('brewmate.logs.v1',JSON.stringify(logs.filter(row=>row.id!==s.id)))
  for(const projected of [changed,absent,new Map(map).set(sourceKey(c.recipeId!),'[]'),new Map(map).set(reports[0].key,'{}')]){
    expect(await classifyOutcomeEntry(v3,projected,crypto)).toBe('recovery')
    await expect(planTemperatureOutcomeRestore(map,projected,section([v3]),crypto,map)).rejects.toThrow()
    expect(await captureOutcomeSection(new Map(projected).set(v3.key,v3.raw),projected,crypto)).toEqual(section([],[],[v3]))
  }
  const different={...v3,raw:v3.raw+' '},opaque={...v3,raw:' {"version":9,"future":1e400}\n'}
  await expect(planTemperatureOutcomeRestore(local,local,section([different]),crypto,map)).rejects.toThrow()
  const io=fake(new Map(map).set(opaque.key,opaque.raw))
  const exported=await addOutcomeBackupSection(download(legacy()),captureOutcomeSnapshot(io.store),crypto)
  expect(JSON.parse(exported.text).data.temperatureOutcomes).toEqual(section([],[],[opaque]))
  expect(exported.notice).toMatch(/только для восстановления/)
  await expect(restore(exported.text,io)).rejects.toThrow()
  expect(io.store.setItem).not.toHaveBeenCalled()
  expect(io.values.get(opaque.key)).toBe(opaque.raw)
  expect(()=>wrapOutcomeBackupJson(legacy(),section([opaque]))).toThrow()
  const dormant=await strength('better','dormant')
  expect(await captureOutcomeSection(new Map(map).set(dormant.key,dormant.raw),map,crypto)).toEqual(section([],[],[dormant]))
})
it('covered archive stays in file, never installed or resurrected; lifecycle-only archive is recovery',async()=>{
  const archive=await strength('unknown','archived'),active=await strength('unknown'),map=baseline()
  const deleted={[c.id]:c.createdAt},dead=outcomeFileSnapshot(parseOutcomeBackupJson(legacy(deleted)).core)
  expect(await captureOutcomeSection(new Map(map).set(archive.key,archive.raw),map,crypto)).toEqual(section([],[],[archive]))
  const io=fake(new Map(dead).set(archive.key,archive.raw))
  const exported=await addOutcomeBackupSection(download(legacy(deleted)),captureOutcomeSnapshot(io.store),crypto)
  expect(JSON.parse(exported.text).data.temperatureOutcomes).toEqual(section([],[archive]))
  expect((await planTemperatureOutcomeRestore(dead,dead,parseOutcomeBackupJson(exported.text).outcomes,crypto,dead)).writes).toEqual([])
  await expect(planTemperatureOutcomeRestore(map,map,section([],[archive]),crypto,dead)).rejects.toThrow()
  await expect(planTemperatureOutcomeRestore(dead,dead,section([active]),crypto,map)).rejects.toThrow()
  expect(io.values.get(archive.key)).toBe(archive.raw)
})
it('private prepared restore rejects changed projected maps or injected raw before writes, partial quota retry exact',async()=>{
  const v1=await known('bitter'),v3=await strength(),map=baseline(),incoming=section([v1,v3])
  const plan=await planTemperatureOutcomeRestore(map,map,incoming,crypto,map),io=fake(map)
  plan.writes[1].raw+=' '
  expect(outcomeRestoreBaselineMatches(plan,map)).toBe(false)
  expect(commitTemperatureOutcomeRestore(plan,io.store).ok).toBe(false)
  expect(io.store.setItem).not.toHaveBeenCalled()
  const forged={...plan,writes:[v3]}
  expect(commitTemperatureOutcomeRestore(forged,io.store).ok).toBe(false)
  const changedProjection=await planTemperatureOutcomeRestore(map,map,incoming,crypto,map)
  ;(changedProjection.projected as Map<string,string>).set('brewmate.deleted.v1','{"unexpected":1}')
  expect(outcomeRestoreBaselineMatches(changedProjection,map)).toBe(false)
  expect(commitTemperatureOutcomeRestore(changedProjection,io.store).ok).toBe(false)
  expect(io.store.setItem).not.toHaveBeenCalled()
  const clean=await planTemperatureOutcomeRestore(map,map,incoming,crypto,map)
  io.store.setItem.mockImplementationOnce((k,v)=>{io.values.set(k,v)}).mockImplementationOnce(()=>{throw Error('quota')})
  expect(commitTemperatureOutcomeRestore(clean,io.store)).toEqual({ok:false,written:1,total:2})
  expect(io.values.get(v1.key)).toBe(v1.raw);expect(io.values.has(v3.key)).toBe(false)
  const retry=await planTemperatureOutcomeRestore(io.values,io.values,incoming,crypto,map)
  expect(commitTemperatureOutcomeRestore(retry,io.store)).toEqual({ok:true,written:1,total:1})
  expect(io.values.get(v3.key)).toBe(v3.raw)
})

it('mixed V1–V4 export/restore exact machine result alongside legacy proofs',async()=>{
  const {freshMoccaOutcome,planMoccaOutcomeSave}=await import('./moccamasterStrengthOutcome')
  const mac=(id:string,doseG:number,createdAt:number)=>{
    const row:BrewLog={...cup(id,doseG,93,createdAt),title:'Moccamaster',method:'moccamaster',waterG:500,
      steps:[{duration:300,pourTo:500}],startedAt:createdAt-300000,durationS:300}
    return {...row,provenance:createBrewLogProvenance(row,createdAt)}
  }
  const ms=mac('ms',30,b.createdAt+301000),mc=mac('mc',28.5,ms.createdAt+301000)
  const base=core()
  const extended={...base,logs:[mc,ms,...base.logs],recipes:[...base.recipes,...[mc,ms].map(row=>({...row,id:row.recipeId}))],
    personal:{...base.personal,trialSources:[...base.personal.trialSources,{recipeId:mc.recipeId,logId:ms.id,logCreatedAt:ms.createdAt}]}}
  const text=JSON.stringify({app:'brewmate-measurements-backup',version:2,data:extended})
  const map=outcomeFileSnapshot(parseOutcomeBackupJson(text).core)
  const machine={source:anchor(ms),child:anchor(mc),method:'moccamaster' as const,axis:'doseG' as const,goal:'too-strong' as const}
  const attestation={sourceGoalConfirmed:true,samePreparationConfirmed:true} as const,fresh=freshMoccaOutcome(machine,attestation,map)
  if(!fresh)throw Error('machine fixture')
  const plan=await planMoccaOutcomeSave({pair:machine,attestation,confirmed:true,result:'better',confirmation:fresh.confirmation,expectedRaw:null,recordedAt:mc.createdAt+1},map,crypto)
  if(plan.kind!=='write')throw Error('machine plan')
  const v4={key:plan.key,raw:JSON.stringify({version:1,lifecycle:'active',recordRaw:plan.raw})}
  const v1=await known('bitter'),v2=await known('astringent'),v3=await strength()
  const io=fake(map),file=wrapOutcomeBackupJson(text,section([v1,v2,v3,v4]))
  expect(await restore(file,io)).toEqual({ok:true,written:4,total:4})
  expect(await restore(file,io)).toEqual({ok:true,written:0,total:0})
  expect(await captureOutcomeSection(captureOutcomeSnapshot(io.store),map,crypto)).toEqual(section([v1,v2,v3,v4]))
})
