import {expect,it,vi,afterEach} from 'vitest'
import type {BrewLog} from '../types'
import {createBrewLogProvenance} from './provenance'
import {sourceKey} from './cupDecision'
const grinder={id:'timemore-c3-esp',label:'Своя',profileId:'11111111-1111-4111-8111-111111111111'}
const water={name:'Мой профиль',gh:60,alkalinity:30,tds:100}
function cup(id:string,doseG:number,createdAt:number,patch:Partial<BrewLog>={}):BrewLog{
 const row:BrewLog={id,recipeId:'recipe-'+id,title:'Switch',method:'hario-switch',beanId:'bean',beanRoastDate:'2026-10-10',doseG,waterG:383,tempC:93,grind:{grinder,setting:'24 клика',size:'medium'},waterPlan:water,waterSnapshot:water,steps:[{duration:120,pourTo:383,valve:'closed'},{duration:60,pourTo:383,valve:'open'}],createdAt,updatedAt:createdAt,startedAt:createdAt-180000,durationS:180,...patch}
 return {...row,provenance:createBrewLogProvenance(row,row.createdAt)}
}
const s=cup('s',23,1700000000000),c=cup('c',23,s.createdAt+181000,{grind:{...s.grind,setting:'25 кликов'}}),anchor=(v:BrewLog)=>({logId:v.id,createdAt:v.createdAt,startedAt:v.startedAt})
const link=sourceKey(c.recipeId!),LOGS='brewmate.logs.v1',DELETED='brewmate.deleted.v1',GRINDER='brewmate.grinder.v1'
const snapshot=(a=s,b=c)=>new Map([[LOGS,JSON.stringify([b,a])],[DELETED,'{}'],[GRINDER,JSON.stringify({grinder,calibration:{}})],[link,JSON.stringify([s.id,s.createdAt])]])
const crypto=globalThis.crypto.subtle
import {outcomeDigest} from './temperatureOutcome'
import {stableJson} from '../sync/merge'
import {classifyOutcomeEntry,captureOutcomeSection,planTemperatureOutcomeRestore,commitTemperatureOutcomeRestore,wrapOutcomeBackupJson,parseOutcomeBackupJson,outcomeFileSnapshot} from './backupTemperatureOutcomes'
const pair={source:anchor(s),child:anchor(c),method:'hario-switch',axis:'grind',goal:'low-sweetness'} as const
const key='brewmate.temperature-outcome.v7.'+JSON.stringify([[s.id,s.createdAt,s.startedAt],[c.id,c.createdAt,c.startedAt],'hario-switch','grind','low-sweetness'])
async function entry(result='better',aroma='preserved'){
 const facts={version:7,source:'user_reported',pair,confirmed:true,result,aroma,recordedAt:c.createdAt+1,answers:{sourceGoalConfirmed:true,samePreparationConfirmed:true}}
 const canonical=stableJson(['switch-sweetness-v7',key,facts,s,c,grinder,snapshot().get(link),null,null,null,null])
 const recordRaw=JSON.stringify({...facts,witness:{algorithm:'SHA-256',schema:7,digest:await outcomeDigest(canonical,crypto)}})
 return {key,raw:JSON.stringify({version:1,lifecycle:'active',recordRaw})}
}
it('reads explicit Switch sweetness and separate aroma without a browser session',async()=>{
 for(const result of ['better','worse','same','unknown'])for(const aroma of ['preserved','lost','unknown'])
  expect(await classifyOutcomeEntry(await entry(result,aroma),snapshot(),crypto)).toBe('active')
})

it('roundtrips a V7 file, retains bytes on retry and rejects conflicting histories before commit',async()=>{
 const item=await entry(),base=snapshot(),full=new Map(base).set(key,item.raw)
 const section=await captureOutcomeSection(full,base,crypto)
 expect(section?.active).toEqual([item])
 const core={app:'brewmate',version:1,logs:[c,s],recipes:[c,s].map(row=>({...row,id:row.recipeId})),beans:[],sessions:[],deleted:{},grinderProfile:{grinder,calibration:{}},personal:{version:1,decisions:[],trialSources:[{recipeId:c.recipeId,logId:s.id,logCreatedAt:s.createdAt}],cva:[]}}
 const file=parseOutcomeBackupJson(wrapOutcomeBackupJson(JSON.stringify(core),section))
 const projected=outcomeFileSnapshot(file.core)
 const plan=await planTemperatureOutcomeRestore(new Map(),projected,file.outcomes,crypto,projected)
 const data=new Map(projected)
 const store={get length(){return data.size},key:(i:number)=>[...data.keys()][i]??null,getItem:(k:string)=>data.get(k)??null,setItem:(k:string,v:string)=>{data.set(k,v)}}
 expect(commitTemperatureOutcomeRestore(plan,store)).toMatchObject({ok:true,written:1})
 expect(data.get(key)).toBe(item.raw)
 expect((await planTemperatureOutcomeRestore(data,data,file.outcomes,crypto,projected)).writes).toEqual([])
 const conflict={...section!,active:[await entry('worse')]}
 await expect(planTemperatureOutcomeRestore(data,data,conflict,crypto,projected)).rejects.toThrow()
 expect(data.get(key)).toBe(item.raw)
})
it('keeps damaged bytes recovery-only and rejects stale context and altered answers',async()=>{
 const item=await entry(),map=snapshot()
 for(const raw of [item.raw.replace('better','worse'),item.raw.replace('preserved','lost'),item.raw.replace('grind','tempC'),' {"bad": ']){
  const damaged=await captureOutcomeSection(new Map(map).set(key,raw),map,crypto)
  expect(damaged?.recovery).toEqual([{key,raw}])
  await expect(planTemperatureOutcomeRestore(map,map,damaged,crypto,map)).rejects.toThrow()
 }
 for(const patch of [{beanId:'other'},{beanRoastDate:'2026-10-11'},{waterSnapshot:{...water,gh:61}},{durationS:42},{startedAt:c.startedAt+1},{steps:[]},{grind:{...c.grind,setting:'26 кликов'}}]){
  expect(await classifyOutcomeEntry(item,snapshot(s,{...c,...patch}),crypto)).toBe('recovery')
 }
 for(const k of [link,GRINDER])expect(await classifyOutcomeEntry(item,new Map(map).set(k,'null'),crypto)).toBe('recovery')
})

it('preserves mixed active V1–V8 bytes through restore planning and retry',async()=>{
 const {brewObservationKey}=await import('./brewObservation')
 const {freshOutcomeComparison,storedOutcomeRaw}=await import('./backupTemperatureOutcomes')
 const {planOutcomeSave}=await import('./temperatureOutcome')
 const {freshStrengthOutcome,planStrengthOutcomeSave}=await import('./strengthOutcome')
 const {freshMoccaOutcome,planMoccaOutcomeSave}=await import('./moccamasterStrengthOutcome')
 const {freshSwitchOutcome,planSwitchOutcomeSave}=await import('./switchStrengthOutcome')
 const {freshSweetnessOutcome,planSweetnessOutcomeSave}=await import('./sweetnessOutcome')
 const map=snapshot(),logs=[s,c],items=[await entry()]
 const answers={flow:'normal',finish:'with-timer',pourCount:3,pouringDurationS:180} as const
 const attestation={sourceGoalConfirmed:true,samePreparationConfirmed:true} as const
 for(const v of [1,2,3,4,5,6]){
  const make=(child:boolean)=>{
   const id=(child?'child':'source')+v,createdAt=s.createdAt+v*1000000+(child?301000:0)
   const row=v===5?cup(id,child?21.8:23,createdAt):cup(id,v===4?(child?28.5:30):(child&&v===3?14.3:15),createdAt,{
    method:v===4?'moccamaster':'v60',waterG:v===4?500:250,tempC:child&&v===6?94:child&&v<=2?92:93,
    steps:v===4?[{duration:300,pourTo:500}]:[{duration:45,pourTo:45},{duration:45,pourTo:150},{duration:90,pourTo:250}],
    ...(v===4?{durationS:300,startedAt:createdAt-300000}:{})})
   return row
  }
  const a=make(false),b=make(true),anchors={source:anchor(a),child:anchor(b)}
  logs.push(a,b)
  map.set(LOGS,JSON.stringify(logs)).set(sourceKey(b.recipeId!),JSON.stringify([a.id,a.createdAt]))
  const req={confirmed:true,result:'better',recordedAt:b.createdAt+1,expectedRaw:null} as const
  const planned=await (async()=>{
   if(v<=2){
    const fresh=freshOutcomeComparison({...anchors,goal:v===1?'bitter':'astringent'},answers,map)!
    return planOutcomeSave({...req,basis:fresh.basis},crypto)
   }
   if(v===3){
    for(const row of [a,b])map.set(brewObservationKey(row)!,JSON.stringify({version:1,source:'user_reported',recordedAtMs:row.createdAt,cup:anchor(row),context:{method:'v60',recipeId:row.recipeId,durationS:row.durationS,durationSource:row.provenance?.fields?.durationS??null},answers}))
    const pair={...anchors,axis:'doseG',goal:'too-strong'} as const
    return planStrengthOutcomeSave({...req,pair,answers,confirmation:freshStrengthOutcome(pair,answers,map)!.confirmation},map,crypto)
   }
   if(v===4){
    const pair={...anchors,method:'moccamaster',axis:'doseG',goal:'too-strong'} as const
    return planMoccaOutcomeSave({...req,pair,attestation,confirmation:freshMoccaOutcome(pair,attestation,map)!.confirmation},map,crypto)
   }
   if(v===5){
    const pair={...anchors,method:'hario-switch',axis:'doseOnlyG',goal:'too-strong'} as const
    return planSwitchOutcomeSave({...req,pair,attestation,confirmation:freshSwitchOutcome(pair,attestation,map)!.confirmation},map,crypto)
   }
   const pair={...anchors,method:'v60',axis:'tempC',goal:'low-sweetness'} as const
   const confirmed={...answers,...attestation}
   return planSweetnessOutcomeSave({...req,pair,answers:confirmed,confirmation:freshSweetnessOutcome(pair,confirmed,map)!.confirmation},map,crypto)
  })()
  if(planned.kind!=='write')throw Error('fixture V'+v)
  items.push({key:planned.key,raw:v<=2?storedOutcomeRaw(planned.raw,'active'):JSON.stringify({version:1,lifecycle:'active',recordRaw:planned.raw})})
 }
 const a=cup('source8',30,s.createdAt+8000000,{method:'moccamaster',waterG:500,tempC:0,steps:[{duration:300,pourTo:500}],durationS:300,startedAt:s.createdAt+7700000})
 const b=cup('child8',31,a.createdAt+301000,{method:'moccamaster',waterG:500,tempC:0,steps:[{duration:300,pourTo:500}],durationS:300,startedAt:a.createdAt+1000})
 const v8pair={source:anchor(a),child:anchor(b),method:'moccamaster',axis:'doseG',goal:'low-sweetness'}
 const v8key='brewmate.temperature-outcome.v8.'+JSON.stringify([[a.id,a.createdAt,a.startedAt],[b.id,b.createdAt,b.startedAt],v8pair.method,v8pair.axis,v8pair.goal])
 const v8facts={version:8,source:'user_reported',pair:v8pair,confirmed:true,result:'worse',aroma:'lost',recordedAt:b.createdAt+1,answers:attestation}
 logs.push(a,b)
 map.set(LOGS,JSON.stringify(logs)).set(sourceKey(b.recipeId!),JSON.stringify([a.id,a.createdAt]))
 const v8canonical=stableJson(['moccamaster-sweetness-v8',v8key,v8facts,a,b,grinder,map.get(sourceKey(b.recipeId!)),null,null,null,null])
 const v8raw=JSON.stringify({version:1,lifecycle:'active',recordRaw:JSON.stringify({...v8facts,witness:{algorithm:'SHA-256',schema:8,digest:await outcomeDigest(v8canonical,crypto)}})})
 const full=new Map(map)
 for(const item of items)full.set(item.key,item.raw)
 full.set(v8key,v8raw)
 const section=await captureOutcomeSection(full,map,crypto)
 expect(section?.active).toEqual(items.slice(1).concat(items[0],{key:v8key,raw:v8raw}))
 expect((await planTemperatureOutcomeRestore(map,map,section,crypto,map)).writes).toEqual(section!.active)
 expect((await planTemperatureOutcomeRestore(full,full,section,crypto,map)).writes).toEqual([])
})

it('isolates V7 from other methods and blocks missing lot and refuses stale restore plans',async()=>{
 const {prepareTemperatureMemory}=await import('./temperatureOutcomeMemory')
 const item=await entry(),map=snapshot(),full=new Map(map).set(key,item.raw)
 const repeat=cup('repeat',23,c.createdAt+181000)
 full.set(sourceKey(repeat.recipeId!),JSON.stringify([s.id,s.createdAt,'repeat']))
 full.set(LOGS,JSON.stringify([repeat,c,s]))
 for(const method of ['v60','hario-switch','moccamaster'] as const){
  for(const goal of ['low-sweetness','too-strong'] as const)
   expect(prepareTemperatureMemory({...repeat,method},goal,{},full).kind).toBe(method==='hario-switch'&&goal==='low-sweetness'?'blocked':'none')
 }
 const section={version:1 as const,active:[item],archived:[],recovery:[]}
 const plan=await planTemperatureOutcomeRestore(map,map,section,crypto,map)
 map.delete(link)
 const store={get length(){return map.size},key:(i:number)=>[...map.keys()][i]??null,getItem:(k:string)=>map.get(k)??null,setItem:()=>{throw Error('unexpected write')}}
 expect(commitTemperatureOutcomeRestore(plan,store)).toMatchObject({ok:false,written:0})
 expect(map.has(key)).toBe(false)
})

import {readSwitchSweetnessHistory,verifySwitchSweetnessHistory,saveSwitchSweetness} from './switchSweetnessStorage'
import {prepareTemperatureMemory,verifyTemperatureMemory,temperatureMemoryStillCurrent} from './temperatureOutcomeMemory'
afterEach(()=>vi.unstubAllGlobals())
function writer(){
 const data=snapshot()
 const set=vi.fn((k:string,v:string)=>data.set(k,v))
 vi.stubGlobal('localStorage',{get length(){return data.size},key:(i:number)=>[...data.keys()][i]??null,getItem:(k:string)=>data.get(k)??null,setItem:set})
 vi.stubGlobal('navigator',{locks:{request:async(_:unknown,_opts:unknown,fn:(lock:unknown)=>unknown)=>fn({})}})
 return {data,set,request:{pair,result:'better' as const,aroma:'preserved' as const,stillCurrent:()=>true}}
}
it.each(['better','same','unknown','worse'] as const)('stores %s once and never overwrites a different assessment',async result=>{
 const f=writer(),request={...f.request,result}
 expect(await saveSwitchSweetness(request)).toBe('saved')
 const saved=new Map(f.data)
 expect(await classifyOutcomeEntry({key,raw:saved.get(key)!},saved,crypto)).toBe('active')
 expect(await saveSwitchSweetness(request)).toBe('saved')
 expect(await saveSwitchSweetness({...request,aroma:'lost'})).toBe('conflict')
 expect(f.data).toEqual(saved)
 expect(f.set).toHaveBeenCalledTimes(1)
})
it('rejects changed bytes while hashing and does not claim a refused write',async()=>{
 const {request,data,set}=writer()
 const pending=saveSwitchSweetness(request)
 data.delete(link)
 expect(await pending).toBe('stale')
 expect(set).not.toHaveBeenCalled()
 data.set(link,snapshot().get(link)!)
 set.mockImplementation(()=>{throw Error('quota')})
 expect(await saveSwitchSweetness(request)).toBe('uncertain')
 expect(data).toEqual(snapshot())
})
it('requires verified positive evidence, exact current context and no competing verdict',async()=>{
 const {data:map,request}=writer(),n=cup('n',23,Date.now()+181000)
 map.set(LOGS,JSON.stringify([n,c,s])).set(sourceKey(n.recipeId!),JSON.stringify([s.id,s.createdAt,'repeat']))
 map.set('brewmate.beans.v1',JSON.stringify([{id:s.beanId,roastDate:s.beanRoastDate}]))
 const read=()=>prepareTemperatureMemory(n,'low-sweetness',{},new Map(map))
 for(const [result,aroma] of [['same','preserved'],['unknown','preserved'],['worse','preserved'],['better','lost'],['better','unknown']]){
  map.set(key,(await entry(result,aroma)).raw)
  expect(read().kind).toBe('blocked')
 }
 map.set(key,(await entry()).raw)
 const candidate=read()
 if(candidate.kind!=='candidate')throw Error(candidate.kind)
 expect(await verifyTemperatureMemory(candidate,crypto)).toBe(true)
 expect(temperatureMemoryStillCurrent(candidate,n,'low-sweetness',{},map)).toBe(true)
 const a=cup('other-source',23,c.createdAt+181000)
 const b=cup('other-child',23,a.createdAt+181000,{grind:c.grind})
 map.set(LOGS,JSON.stringify([n,b,a,c,s])).set(sourceKey(b.recipeId!),JSON.stringify([a.id,a.createdAt]))
 expect(await saveSwitchSweetness({...request,pair:{...pair,source:anchor(a),child:anchor(b)},result:'worse'})).toBe('saved')
 expect(read().kind).toBe('conflict')
 map.set(DELETED,JSON.stringify({[a.id]:b.createdAt+1}))
 expect(read().kind).toBe('candidate')
 map.delete(GRINDER)
 expect(temperatureMemoryStillCurrent(candidate,n,'low-sweetness',{},map)).toBe(false)
 expect(read().kind).toBe('blocked')
})
it('only presents a single verified live V7 for this exact child',async()=>{
 const {data}=writer()
 const read=()=>readSwitchSweetnessHistory(pair.child)
 expect(read().kind).toBe('none')
 const item=await entry('worse','lost')
 data.set(key,item.raw)
 expect(readSwitchSweetnessHistory(pair.source).kind).toBe('none')
 expect(readSwitchSweetnessHistory({...pair.child,startedAt:c.startedAt+1}).kind).toBe('none')
 const history=read()
 if(history.kind!=='candidate')throw Error(history.kind)
 expect(await verifySwitchSweetnessHistory(history)).toBe(true)
 const pending=verifySwitchSweetnessHistory(history)
 data.delete(link)
 expect(await pending).toBe(false)
 const stale=read()
 if(stale.kind!=='candidate')throw Error(stale.kind)
 expect(await verifySwitchSweetnessHistory(stale)).toBe(false)
 data.set(link,snapshot().get(link)!)
 data.set(key,'broken')
 expect(read().kind).toBe('blocked')
 data.set(key,item.raw).set(key.replace('"s"','"another"'),item.raw)
 expect(read().kind).toBe('blocked')
})
