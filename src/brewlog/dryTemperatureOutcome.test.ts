import {expect,it,vi} from 'vitest'
import type {BrewLog} from '../types'
import {createBrewLogProvenance} from './provenance'
import {sourceKey} from './cupDecision'
import {repeatPlanFromLog} from './repeatPlan'
import {canonicalOutcomeWitness,confirmOutcomeWrite,guardOutcomeWrite,outcomeDigest,outcomeKey,parseTemperatureOutcome,planOutcomeSave,type OutcomeBasis} from './temperatureOutcome'
import {captureOutcomeSection,classifyOutcomeEntry,commitTemperatureOutcomeRestore,findTemperatureOutcomeForChild,freshOutcomeComparison,outcomeFileSnapshot,parseOutcomeBackupJson,planTemperatureOutcomeRestore,recordFor,storedOutcomeRaw,wrapOutcomeBackupJson,type OutcomeSection} from './backupTemperatureOutcomes'
import {prepareTemperatureMemory,temperatureMemoryStillCurrent,verifyTemperatureMemory} from './temperatureOutcomeMemory'
import {temperatureReview} from './temperatureReview'
import {readBrewObservation} from './brewObservation'

const LOGS='brewmate.logs.v1',DELETED='brewmate.deleted.v1',GRINDER='brewmate.grinder.v1',BEANS='brewmate.beans.v1',RECIPES='brewmate.recipes.v1'
const grinder={id:'timemore-c3-esp',label:'Своя',profileId:'11111111-1111-4111-8111-111111111111'}
const water={name:'Своя',gh:60,alkalinity:30,tds:100}
function cup(id:string,tempC:number,createdAt:number):BrewLog{
  const row:BrewLog={id,recipeId:'r-'+id,title:'V60',method:'v60',beanId:'bean',beanRoastDate:'2026-10-10',doseG:15,waterG:250,tempC,
    grind:{grinder,setting:'24 клика',size:'medium'},waterSnapshot:water,waterPlan:water,
    steps:[{duration:45,pourTo:45},{duration:45,pourTo:150},{duration:90,pourTo:250}],createdAt,updatedAt:createdAt,startedAt:createdAt-180000,durationS:180}
  return {...row,provenance:createBrewLogProvenance(row,createdAt)}
}
const s=cup('s',93,1700000000000),c=cup('c',92,s.createdAt+181000),n=cup('n',93,c.createdAt+181000)
const anchor=(v:BrewLog)=>({logId:v.id,createdAt:v.createdAt,startedAt:v.startedAt})
const link=JSON.stringify([s.id,s.createdAt]),report={flow:'normal' as const},answers={...report,finish:null,pourCount:null,pouringDurationS:null}
const bitterPair={source:anchor(s),child:anchor(c),goal:'bitter' as const},dryPair={...bitterPair,goal:'astringent' as const}
const base=()=>new Map([[LOGS,JSON.stringify([n,c,s])],[DELETED,'{}'],[GRINDER,JSON.stringify({grinder,calibration:{}})],[BEANS,JSON.stringify([{id:'bean',roastDate:'2026-10-10'}])],[RECIPES,'[]'],[sourceKey(c.recipeId!),link],[sourceKey(n.recipeId!),JSON.stringify([s.id,s.createdAt,'repeat'])]])
const backupBase=()=>{const map=base();map.delete(BEANS);map.delete(RECIPES);return map}
const literalBasis={pair:bitterPair,sourceRow:JSON.stringify(s),childRow:JSON.stringify(c),sourcePlan:JSON.stringify(repeatPlanFromLog(s)),childPlan:JSON.stringify(repeatPlanFromLog(c)),link,answers,sourceDecision:null,childDecision:null,sourceObservation:null,childObservation:null}
const dryBasis:OutcomeBasis={...literalBasis,pair:dryPair}
const crypto=globalThis.crypto.subtle
async function planned(goal:'bitter'|'astringent',expectedRaw:string|null=null,result:'better'|'worse'='better'){
  const basis=goal==='bitter'?literalBasis:dryBasis
  const p=await planOutcomeSave({basis,result,confirmed:true,recordedAt:c.createdAt+1,expectedRaw},crypto)
  if(p.kind!=='write'&&p.kind!=='unchanged')throw Error('Expected protected goal write: '+goal+' '+p.kind)
  return p
}
async function entry(goal:'bitter'|'astringent',lifecycle:'active'|'dormant'|'archived'='active'){
  const p=await planned(goal);return {key:p.key,raw:storedOutcomeRaw(p.raw,lifecycle)}
}
const section=(active:Awaited<ReturnType<typeof entry>>[]=[],archived:typeof active=[],recovery:typeof active=[]):OutcomeSection=>({version:1,active,archived,recovery})
const legacy=JSON.stringify({app:'brewmate',version:1,logs:[n,c,s],deleted:{},recipes:[n,c,s].map(row=>({...row,id:row.recipeId})),grinderProfile:{grinder,calibration:{}},personal:{version:1,decisions:[],trialSources:[{recipeId:c.recipeId,logId:s.id,logCreatedAt:s.createdAt},{recipeId:n.recipeId,logId:s.id,logCreatedAt:s.createdAt,repeat:true}],cva:[]}})
function fake(initial:Map<string,string>){const values=new Map(initial);return {values,store:{get length(){return values.size},key:(i:number)=>[...values.keys()][i]??null,getItem:(k:string)=>values.get(k)??null,setItem:vi.fn((k:string,v:string)=>{values.set(k,v)})}}}
const mutateInner=(value:Awaited<ReturnType<typeof entry>>,fn:(inner:Record<string,unknown>)=>void)=>{const outer=JSON.parse(value.raw),inner=JSON.parse(outer.recordRaw);fn(inner);outer.recordRaw=JSON.stringify(inner);return {...value,raw:JSON.stringify(outer)}}

it('separate goal key and schema2 witness, immutable legacy v1 key/tuple/raw, no v1 relabel',async()=>{
  const b=await planned('bitter')
  expect(b.key).toBe('brewmate.temperature-outcome.v1.'+JSON.stringify([[s.id,s.createdAt,s.startedAt],[c.id,c.createdAt,c.startedAt],'bitter']))
  expect(JSON.parse(b.canonical).slice(0,3)).toEqual(['brewmate.temperature-outcome-witness',1,b.key])
  expect(parseTemperatureOutcome(b.raw)).toMatchObject({version:1,pair:bitterPair,witness:{schema:1}})
  const d=await planned('astringent')
  expect(d.key).toBe('brewmate.temperature-outcome.v2.'+JSON.stringify([[s.id,s.createdAt,s.startedAt],[c.id,c.createdAt,c.startedAt],'astringent']))
  expect(outcomeKey(dryPair)).toBe(d.key);expect(d.key).not.toBe(b.key)
  expect(canonicalOutcomeWitness(dryBasis)).toBe(d.canonical)
  expect(JSON.parse(d.canonical).slice(0,3)).toEqual(['brewmate.temperature-outcome-witness',2,d.key])
  expect(JSON.parse(d.raw)).toMatchObject({version:2,pair:dryPair,witness:{schema:2,digest:await outcomeDigest(d.canonical,crypto)}})
  expect(JSON.parse(d.raw).witness.digest).not.toBe(JSON.parse(b.raw).witness.digest)
  expect(parseTemperatureOutcome(d.raw)).toBeNull()
  expect(await planned('bitter')).toEqual(b)
  expect(guardOutcomeWrite(d,dryBasis,null)).toBe(true);expect(guardOutcomeWrite(d,literalBasis,null)).toBe(false)
  expect(confirmOutcomeWrite(d,dryBasis,d.raw)).toBe(true);expect(confirmOutcomeWrite(d,literalBasis,d.raw)).toBe(false)
  expect(await planned('astringent',d.raw)).toMatchObject({kind:'unchanged',raw:d.raw})
  expect((await planOutcomeSave({basis:dryBasis,result:'better',confirmed:true,recordedAt:c.createdAt+2,expectedRaw:b.raw},crypto)).kind).toBe('reject')
  expect((await planOutcomeSave({basis:dryBasis,result:'worse',confirmed:true,recordedAt:c.createdAt+2,expectedRaw:d.raw},crypto)).kind).toBe('reject')
  expect((await planOutcomeSave({basis:dryBasis,result:'skip',confirmed:false,recordedAt:c.createdAt+2,expectedRaw:null},crypto)).kind).toBe('skip')
  expect((await planOutcomeSave({basis:dryBasis,result:'better',confirmed:false,recordedAt:c.createdAt+2,expectedRaw:null},crypto)).kind).toBe('reject')
})
it('mixed valid V3 inner records same child restore independent exact bytes, old history remains bitter',async()=>{
  const a=await entry('bitter'),d=await entry('astringent'),data=backupBase()
  expect(recordFor(d)?.record).toMatchObject({version:2,pair:dryPair})
  const mixed=wrapOutcomeBackupJson(legacy,section([a,d])),parsed=parseOutcomeBackupJson(mixed)
  expect(JSON.parse(mixed).version).toBe(3);expect(parsed.outcomes).toEqual(section([a,d]))
  const from=outcomeFileSnapshot(parsed.core)
  expect(freshOutcomeComparison(dryPair,answers,from)?.basis.pair).toEqual(dryPair)
  for(const e of [a,d])expect(await classifyOutcomeEntry(e,from,crypto)).toBe('active')
  const plan=await planTemperatureOutcomeRestore(data,data,parsed.outcomes,crypto,from),{store,values}=fake(data)
  expect(commitTemperatureOutcomeRestore(plan,store)).toEqual({ok:true,written:2,total:2})
  expect(values.get(a.key)).toBe(a.raw);expect(values.get(d.key)).toBe(d.raw)
  expect(findTemperatureOutcomeForChild(values,anchor(c))).toEqual(recordFor(a)?.record)
  expect(findTemperatureOutcomeForChild(new Map(data).set(d.key,d.raw),anchor(c))).toBeUndefined()
  expect(await captureOutcomeSection(values,values,crypto)).toEqual(section([a,d]))
  expect((await planTemperatureOutcomeRestore(values,values,parsed.outcomes,crypto,from)).writes).toEqual([])
  const io={read:(key:string)=>values.get(key)??null,grinder:()=>grinder,observation:(row:BrewLog)=>readBrewObservation(row,{store:{getItem:key=>values.get(key)??null},readLogs:()=>[n,c,s],readDeleted:()=>({})})}
  expect(temperatureReview(c,[n,c,s],'astringent',report,undefined,io)).toEqual({kind:'other'})
})
it('strict version, goal, schema, prefix; borrowed digest and stale dependencies cannot be active',async()=>{
  const a=await entry('bitter'),d=await entry('astringent'),data=backupBase(),from=outcomeFileSnapshot(JSON.parse(legacy))
  const wrong=[mutateInner(d,v=>{v.version=1}),mutateInner(d,v=>{v.pair={...dryPair,goal:'bitter'}}),mutateInner(d,v=>{v.witness={...v.witness as object,schema:1}}),{...d,key:d.key.replace('.v2.','.v1.')},mutateInner(d,v=>{v.pair={...dryPair,goal:'sweet'}})]
  for(const e of wrong){expect(recordFor(e)).toBeUndefined();expect(await classifyOutcomeEntry(e,data,crypto)).toBe('recovery');expect(()=>wrapOutcomeBackupJson(legacy,section([a,e]))).toThrow()}
  const stolen=mutateInner(d,v=>{v.witness={...v.witness as object,digest:recordFor(a)!.record.witness.digest}})
  expect(await classifyOutcomeEntry(stolen,data,crypto)).toBe('recovery')
  await expect(planTemperatureOutcomeRestore(data,data,section([a,stolen]),crypto,from)).rejects.toThrow()
  for(const log of [s,c]){const changed=new Map(data).set(LOGS,JSON.stringify([n,c,s].map(row=>row.id===log.id?{...row,notes:'later note'}:row)));expect(await classifyOutcomeEntry(d,changed,crypto)).toBe('recovery')}
  const opaque={key:'brewmate.temperature-outcome.v3.unknown',raw:'  {"future":1e400}\n'}
  expect(await captureOutcomeSection(new Map(data).set(a.key,a.raw).set(d.key,d.raw).set(opaque.key,opaque.raw),data,crypto)).toEqual(section([a,d],[],[opaque]))
})
it('mixed partial retry, stale exact baseline, covering archive, and dormant cannot resurrect',async()=>{
  const a=await entry('bitter'),d=await entry('astringent'),data=backupBase(),from=outcomeFileSnapshot(JSON.parse(legacy))
  const plan=await planTemperatureOutcomeRestore(data,data,section([a,d]),crypto,from),{store,values}=fake(data)
  store.setItem.mockImplementationOnce((k,v)=>{values.set(k,v)}).mockImplementationOnce(()=>{throw Error('quota')})
  expect(commitTemperatureOutcomeRestore(plan,store)).toEqual({ok:false,written:1,total:2});expect(values.get(a.key)).toBe(a.raw);expect(values.has(d.key)).toBe(false)
  const retry=await planTemperatureOutcomeRestore(values,values,section([a,d]),crypto,from)
  expect(commitTemperatureOutcomeRestore(retry,store)).toEqual({ok:true,written:1,total:1});expect(values.get(d.key)).toBe(d.raw)
  const stale=await planTemperatureOutcomeRestore(values,values,section([a,d]),crypto,from);values.set(d.key,d.raw+' ')
  expect(commitTemperatureOutcomeRestore(stale,store)).toEqual({ok:false,written:0,total:0})
  const dead=new Map(data).set(DELETED,JSON.stringify({[c.id]:c.createdAt})),archived=await entry('astringent','archived'),dormant=await entry('astringent','dormant')
  expect(await classifyOutcomeEntry(d,dead,crypto)).toBe('archived');expect(await captureOutcomeSection(new Map(data).set(archived.key,archived.raw),data,crypto)).toEqual(section([],[],[archived]))
  expect(await classifyOutcomeEntry(dormant,data,crypto)).toBe('recovery')
  await expect(planTemperatureOutcomeRestore(data,data,section([],[archived]),crypto,dead)).rejects.toThrow()
  expect((await planTemperatureOutcomeRestore(dead,dead,section([],[archived]),crypto,dead)).writes).toEqual([])
})
it('known verified dry sibling does not block bitter uniqueness; unknown or stale dry cannot give action',async()=>{
  const a=await entry('bitter'),d=await entry('astringent'),map=base().set(a.key,a.raw).set(d.key,d.raw)
  const value=prepareTemperatureMemory(n,'bitter',report,map);expect(value.kind).toBe('candidate');if(value.kind!=='candidate')throw Error('bitter candidate')
  expect(value.record.pair.goal).toBe('bitter');expect(await verifyTemperatureMemory(value,crypto)).toBe(true)
  expect(temperatureMemoryStillCurrent(value,n,'bitter',report,map)).toBe(true)
  const dry=prepareTemperatureMemory(n,'astringent',report,map);expect(dry.kind).toBe('candidate');if(dry.kind!=='candidate')throw Error('dry candidate')
  expect(dry.record.pair.goal).toBe('astringent');expect(dry.record.version).toBe(2);expect(await verifyTemperatureMemory(dry,crypto)).toBe(true)
  expect(temperatureMemoryStillCurrent(dry,n,'astringent',report,map)).toBe(true)
  expect(prepareTemperatureMemory(n,'bitter',report,new Map(map).set(d.key,'unknown')).kind).toBe('blocked')
  const stolen=mutateInner(d,v=>{v.witness={...v.witness as object,digest:recordFor(a)!.record.witness.digest}}),bad=new Map(map).set(d.key,stolen.raw)
  const candidate=prepareTemperatureMemory(n,'bitter',report,bad)
  if(candidate.kind==='candidate'){expect(await verifyTemperatureMemory(candidate,crypto)).toBe(false);expect(temperatureMemoryStillCurrent(candidate,n,'bitter',report,bad)).toBe(false)}else expect(candidate.kind).toBe('blocked')
  expect(temperatureMemoryStillCurrent(value,n,'bitter',report,bad)).toBe(false)
})
