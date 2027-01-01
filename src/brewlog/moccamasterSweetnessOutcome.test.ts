import {expect,it,vi,afterEach} from 'vitest'
import type {BrewLog} from '../types'
import {createBrewLogProvenance} from './provenance'
import {sourceKey} from './cupDecision'
const grinder={id:'timemore-c3-esp',label:'Своя',profileId:'11111111-1111-4111-8111-111111111111'}
const water={name:'Мой профиль',gh:60,alkalinity:30,tds:100}
function cup(id:string,doseG:number,createdAt:number,patch:Partial<BrewLog>={}):BrewLog{
 const row:BrewLog={id,recipeId:'recipe-'+id,title:'Moccamaster',method:'moccamaster',beanId:'bean',beanRoastDate:'2026-10-10',doseG,waterG:500,tempC:0,grind:{grinder,setting:'24 клика',size:'medium'},waterPlan:water,waterSnapshot:water,steps:[{duration:300,pourTo:500}],createdAt,updatedAt:createdAt,startedAt:createdAt-300000,durationS:300,...patch}
 return {...row,provenance:createBrewLogProvenance(row,row.createdAt)}
}
const s=cup('s',30,1700000000000),c=cup('c',31,s.createdAt+301000),anchor=(v:BrewLog)=>({logId:v.id,createdAt:v.createdAt,startedAt:v.startedAt})
const link=sourceKey(c.recipeId!),LOGS='brewmate.logs.v1',DELETED='brewmate.deleted.v1',GRINDER='brewmate.grinder.v1'
const snapshot=(a=s,b=c)=>new Map([[LOGS,JSON.stringify([b,a])],[DELETED,'{}'],[GRINDER,JSON.stringify({grinder,calibration:{}})],[link,JSON.stringify([s.id,s.createdAt])]])
const crypto=globalThis.crypto.subtle
import {outcomeDigest} from './temperatureOutcome'
import {stableJson} from '../sync/merge'
import {classifyOutcomeEntry,captureOutcomeSection,planTemperatureOutcomeRestore,commitTemperatureOutcomeRestore,wrapOutcomeBackupJson,parseOutcomeBackupJson,outcomeFileSnapshot} from './backupTemperatureOutcomes'
const pair={source:anchor(s),child:anchor(c),method:'moccamaster',axis:'doseG',goal:'low-sweetness'} as const
const key='brewmate.temperature-outcome.v8.'+JSON.stringify([[s.id,s.createdAt,s.startedAt],[c.id,c.createdAt,c.startedAt],'moccamaster','doseG','low-sweetness'])
async function entry(result='better',aroma='preserved'){
 const facts={version:8,source:'user_reported',pair,confirmed:true,result,aroma,recordedAt:c.createdAt+1,answers:{sourceGoalConfirmed:true,samePreparationConfirmed:true}}
 const canonical=stableJson(['moccamaster-sweetness-v8',key,facts,s,c,grinder,snapshot().get(link),null,null,null,null])
 const recordRaw=JSON.stringify({...facts,witness:{algorithm:'SHA-256',schema:8,digest:await outcomeDigest(canonical,crypto)}})
 return {key,raw:JSON.stringify({version:1,lifecycle:'active',recordRaw})}
}
it('reads explicit Moccamaster sweetness and separate aroma without a browser session',async()=>{
 for(const result of ['better','worse','same','unknown'])for(const aroma of ['preserved','lost','unknown'])
  expect(await classifyOutcomeEntry(await entry(result,aroma),snapshot(),crypto)).toBe('active')
})

it('roundtrips a V8 file, retains bytes on retry and rejects conflicting histories before commit',async()=>{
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
 for(const raw of [item.raw.replace('better','worse'),item.raw.replace('preserved','lost'),item.raw.replace('doseG','tempC'),' {"bad": ']){
  const damaged=await captureOutcomeSection(new Map(map).set(key,raw),map,crypto)
  expect(damaged?.recovery).toEqual([{key,raw}])
  await expect(planTemperatureOutcomeRestore(map,map,damaged,crypto,map)).rejects.toThrow()
 }
 for(const patch of [{beanId:'other'},{beanRoastDate:'2026-10-11'},{waterSnapshot:{...water,gh:61}},{durationS:42},{startedAt:c.startedAt+1},{steps:[]},{grind:{...c.grind,setting:'26 кликов'}}]){
  expect(await classifyOutcomeEntry(item,snapshot(s,{...c,...patch}),crypto)).toBe('recovery')
 }
 for(const k of [link,GRINDER])expect(await classifyOutcomeEntry(item,new Map(map).set(k,'null'),crypto)).toBe('recovery')
})


it('checks method, dose-only, explicit actual water and profile instead of accepting a recreated hash',async()=>{
  for(const [a,b] of [[s,{...c,method:'hario-switch'}],[s,{...c,doseG:s.doseG}],[s,{...c,waterSnapshot:undefined}],[s,{...c,grind:{...c.grind,setting:'25 кликов'}}],[s,{...c,waterG:501}],[s,{...c,tempC:93}]]){
    const map=snapshot(a as BrewLog,b as BrewLog)
    const item=await entry()
    const envelope=JSON.parse(item.raw),record=JSON.parse(envelope.recordRaw)
    const {witness:_witness,...facts}=record
    record.witness.digest=await outcomeDigest(stableJson(['moccamaster-sweetness-v8',key,facts,a,b,grinder,map.get(link),null,null,null,null]),crypto)
    envelope.recordRaw=JSON.stringify(record)
    expect(await classifyOutcomeEntry({key,raw:JSON.stringify(envelope)},map,crypto)).toBe('recovery')
  }
})

it('V8 remains isolated from other methods and rejects missing lot',async()=>{
 const {prepareTemperatureMemory}=await import('./temperatureOutcomeMemory')
 const item=await entry(),map=snapshot(),full=new Map(map).set(key,item.raw)
 const repeat=cup('repeat',30,c.createdAt+301000)
 full.set(sourceKey(repeat.recipeId!),JSON.stringify([s.id,s.createdAt,'repeat']))
 full.set(LOGS,JSON.stringify([repeat,c,s]))
 for(const method of ['v60','hario-switch','moccamaster'] as const){
  for(const goal of ['low-sweetness','too-strong'] as const)
   expect(prepareTemperatureMemory({...repeat,method},goal,{},full).kind).toBe(method==='moccamaster'&&goal==='low-sweetness'?'blocked':'none')
 }
})

import {readMoccaSweetnessHistory,verifyMoccaSweetnessHistory,saveMoccaSweetness} from './moccamasterSweetnessStorage'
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
 expect(await saveMoccaSweetness(request)).toBe('saved')
 const saved=new Map(f.data)
 expect(await classifyOutcomeEntry({key,raw:saved.get(key)!},saved,crypto)).toBe('active')
 expect(await saveMoccaSweetness(request)).toBe('saved')
 expect(await saveMoccaSweetness({...request,aroma:'lost'})).toBe('conflict')
 expect(f.data).toEqual(saved)
 expect(f.set).toHaveBeenCalledTimes(1)
})
it('rejects changed bytes while hashing and does not claim a refused write',async()=>{
 const {request,data,set}=writer()
 const pending=saveMoccaSweetness(request)
 data.delete(link)
 expect(await pending).toBe('stale')
 expect(set).not.toHaveBeenCalled()
 data.set(link,snapshot().get(link)!)
 set.mockImplementation(()=>{throw Error('quota')})
 expect(await saveMoccaSweetness(request)).toBe('uncertain')
 expect(data).toEqual(snapshot())
})
it('requires verified positive evidence, exact current context and no competing verdict',async()=>{
 const {data:map,request}=writer(),n=cup('n',30,Date.now()+301000)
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
 const a=cup('other-source',30,c.createdAt+301000)
 const b=cup('other-child',31,a.createdAt+301000)
 map.set(LOGS,JSON.stringify([n,b,a,c,s])).set(sourceKey(b.recipeId!),JSON.stringify([a.id,a.createdAt]))
 expect(await saveMoccaSweetness({...request,pair:{...pair,source:anchor(a),child:anchor(b)},result:'worse'})).toBe('saved')
 expect(read().kind).toBe('conflict')
 map.set(DELETED,JSON.stringify({[a.id]:b.createdAt+1}))
 expect(read().kind).toBe('candidate')
 map.delete(GRINDER)
 expect(temperatureMemoryStillCurrent(candidate,n,'low-sweetness',{},map)).toBe(false)
 expect(read().kind).toBe('blocked')
})
it('only presents a single verified live V8 for this exact child',async()=>{
 const {data}=writer()
 const read=()=>readMoccaSweetnessHistory(pair.child)
 expect(read().kind).toBe('none')
 const item=await entry('worse','lost')
 data.set(key,item.raw)
 expect(readMoccaSweetnessHistory(pair.source).kind).toBe('none')
 expect(readMoccaSweetnessHistory({...pair.child,startedAt:c.startedAt+1}).kind).toBe('none')
 const history=read()
 if(history.kind!=='candidate')throw Error(history.kind)
 expect(await verifyMoccaSweetnessHistory(history)).toBe(true)
 const pending=verifyMoccaSweetnessHistory(history)
 data.delete(link)
 expect(await pending).toBe(false)
 const stale=read()
 if(stale.kind!=='candidate')throw Error(stale.kind)
 expect(await verifyMoccaSweetnessHistory(stale)).toBe(false)
 data.set(link,snapshot().get(link)!)
 data.set(key,'broken')
 expect(read().kind).toBe('blocked')
 data.set(key,item.raw).set(key.replace('"s"','"another"'),item.raw)
 expect(read().kind).toBe('blocked')
})
