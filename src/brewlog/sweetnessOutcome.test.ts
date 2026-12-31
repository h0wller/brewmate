import {expect,it} from 'vitest'
import type {BrewLog} from '../types'
import {createBrewLogProvenance} from './provenance'
import {sourceKey} from './cupDecision'
import {freshSweetnessOutcome,guardSweetnessOutcomeWrite,sweetnessOutcomeKey,parseSweetnessOutcome,planSweetnessOutcomeSave,verifySweetnessOutcome,type SweetnessPair} from './sweetnessOutcome'
import {parseStrengthOutcome} from './strengthOutcome'
import {parseMoccaOutcome} from './moccamasterStrengthOutcome'
import {parseGoalTemperatureOutcome,outcomeDigest} from './temperatureOutcome'
const grinder={id:'timemore-c3-esp',label:'Своя',profileId:'11111111-1111-4111-8111-111111111111'}
const water={name:'Мой профиль',gh:60,alkalinity:30,tds:100}
function cup(id:string,tempC:number,createdAt:number,patch:Partial<BrewLog>={}):BrewLog{
 const row:BrewLog={id,recipeId:'recipe-'+id,title:'V60',method:'v60',beanId:'bean',beanRoastDate:'2026-10-10',doseG:15,waterG:250,tempC,grind:{grinder,setting:'24 клика',size:'medium'},waterPlan:water,waterSnapshot:water,steps:[{duration:45,pourTo:45},{duration:45,pourTo:150},{duration:90,pourTo:250}],createdAt,updatedAt:createdAt,startedAt:createdAt-180000,durationS:180,...patch}
 return {...row,provenance:createBrewLogProvenance(row,row.createdAt)}
}
const s=cup('s',93,1700000000000),c=cup('c',94,s.createdAt+181000),anchor=(v:BrewLog)=>({logId:v.id,createdAt:v.createdAt,startedAt:v.startedAt})
const pair:SweetnessPair={source:anchor(s),child:anchor(c),method:'v60',axis:'tempC',goal:'low-sweetness'}
const answers={sourceGoalConfirmed:true,samePreparationConfirmed:true,flow:'normal',finish:null,pourCount:null,pouringDurationS:null} as const
const key=sweetnessOutcomeKey(pair)!,link=sourceKey(c.recipeId!),LOGS='brewmate.logs.v1',DELETED='brewmate.deleted.v1',GRINDER='brewmate.grinder.v1'
const snapshot=(a=s,b=c)=>new Map([[LOGS,JSON.stringify([b,a])],[DELETED,'{}'],[GRINDER,JSON.stringify({grinder,calibration:{}})],[link,JSON.stringify([s.id,s.createdAt])]])
const crypto=globalThis.crypto.subtle
function request(map=snapshot()){
 const fresh=freshSweetnessOutcome(pair,answers,map);if(!fresh)throw Error('missing eligible pair')
 return {pair,answers,confirmed:true,confirmation:fresh.confirmation,result:'better' as const,recordedAt:c.createdAt+1,expectedRaw:null}
}
it.each(['better','worse','same','unknown'] as const)('explicit %s, exact V60 sweetness wire and idempotent raw',async result=>{
 const map=snapshot(),before=new Map(map),req={...request(map),result},fresh=freshSweetnessOutcome(pair,answers,map)!
 const plan=await planSweetnessOutcomeSave(req,map,crypto);expect(plan.kind).toBe('write');if(plan.kind!=='write')throw Error('write')
 expect(parseSweetnessOutcome(plan.raw,key)).toMatchObject({version:6,pair,answers,result,witness:{schema:6,digest:await outcomeDigest(fresh.canonical,crypto)}})
 expect(parseMoccaOutcome(plan.raw,key)).toBeNull();expect(parseStrengthOutcome(plan.raw,key)).toBeNull();expect(parseGoalTemperatureOutcome(plan.raw)).toBeNull()
 expect(await verifySweetnessOutcome(plan.raw,key,map,crypto)).toBe(true);expect(guardSweetnessOutcomeWrite(plan,map,null)).toBe(true)
 const existing=new Map(map).set(key,plan.raw)
 expect(await planSweetnessOutcomeSave({...req,expectedRaw:plan.raw,recordedAt:c.createdAt+2},existing,crypto)).toMatchObject({kind:'unchanged',raw:plan.raw})
 expect(await planSweetnessOutcomeSave({...req,expectedRaw:plan.raw,result:result==='better'?'worse':'better'},existing,crypto)).toEqual({kind:'reject'})
 expect(await planSweetnessOutcomeSave({...req,result:'skip',confirmed:false},map,crypto)).toEqual({kind:'skip'})
 expect(await planSweetnessOutcomeSave({...req,confirmed:false},map,crypto)).toEqual({kind:'reject'});expect(map).toEqual(before)
})
it('strict wire, matching anchors and independent affirmative claims',async()=>{
 const map=snapshot(),req=request(map),plan=await planSweetnessOutcomeSave(req,map,crypto);if(plan.kind!=='write')throw Error('write')
 const value=JSON.parse(plan.raw)
 for(const invalid of [{...value,extra:true},{...value,version:3},{...value,source:'measured'},{...value,confirmed:false},{...value,result:'skip'},
 {...value,pair:{...pair,method:'moccamaster'}},{...value,pair:{...pair,axis:'doseG'}},{...value,pair:{...pair,method:'hario-switch'}},{...value,pair:{...pair,axis:'doseOnlyG'}},{...value,pair:{...pair,child:pair.source}},
 {...value,answers:{sourceGoalConfirmed:false,samePreparationConfirmed:true}},{...value,answers:{sourceGoalConfirmed:true,samePreparationConfirmed:false}},
 {...value,answers:{...answers,flow:'slow'}},{...value,recordedAt:c.createdAt-1},{...value,witness:{...value.witness,schema:3}},{...value,witness:{...value.witness,digest:'not a digest'}}])expect(parseSweetnessOutcome(JSON.stringify(invalid),key)).toBeNull()
 expect(parseSweetnessOutcome(plan.raw,key+'bad')).toBeNull();expect(parseSweetnessOutcome(plan.raw.replace('"confirmed":true','"confirmed":true,"confirmed":true'),key)).toBeNull()
})
it('never promotes legacy, partial, unlike actual, edited or changed-context cups',()=>{
 const partial={name:'Only TDS',tds:20}
 for(const [a,b] of [[cup('s',93,s.createdAt,{waterSnapshot:undefined}),cup('c',94,c.createdAt,{waterSnapshot:undefined})],
 [cup('s',93,s.createdAt,{waterSnapshot:partial}),cup('c',94,c.createdAt,{waterSnapshot:partial})],[s,cup('c',94,c.createdAt,{waterSnapshot:{...water,gh:70}})],
 [s,{...c,provenance:undefined}],[s,{...c,updatedAt:c.createdAt+1}],[s,cup('c',94,c.createdAt,{waterSnapshot:undefined})]]){
  expect(freshSweetnessOutcome(pair,answers,snapshot(a,b))).toBeUndefined()
 }
 const marked=snapshot();marked.set(DELETED,JSON.stringify({[c.id]:c.createdAt}));expect(freshSweetnessOutcome(pair,answers,marked)).toBeUndefined()
 const stale=snapshot();stale.delete(link);expect(freshSweetnessOutcome(pair,answers,stale)).toBeUndefined()
 const dup=snapshot();dup.set(LOGS,JSON.stringify([c,s,c]));expect(freshSweetnessOutcome(pair,answers,dup)).toBeUndefined()
})
it('verify and write guards reject changed raw after digest preparation',async()=>{
 const map=snapshot(),plan=await planSweetnessOutcomeSave(request(map),map,crypto);if(plan.kind!=='write')throw Error('write')
 for(const changed of [new Map(map).set(LOGS,JSON.stringify([{...c,notes:'changed'},s])),new Map(map).set(link,JSON.stringify([s.id,s.createdAt,'repeat'])),new Map(map).set(GRINDER,JSON.stringify({grinder:{...grinder,label:'Changed'},calibration:{}}))]){
  expect(guardSweetnessOutcomeWrite(plan,changed,null)).toBe(false);expect(await verifySweetnessOutcome(plan.raw,key,changed,crypto)).toBe(false)
 }
})

it('protected envelope: exact active export, recovery and covered archive remain distinct',async()=>{
 const {captureOutcomeSection,classifyOutcomeEntry,planTemperatureOutcomeRestore,recordFor,protectedRecordFor}=await import('./backupTemperatureOutcomes')
 const map=snapshot(),plan=await planSweetnessOutcomeSave(request(map),map,crypto);if(plan.kind!=='write')throw Error('write')
 const item={key,raw:'  '+JSON.stringify({version:1,lifecycle:'active',recordRaw:plan.raw},null,2)+'\n'}
 const full=new Map(map).set(key,item.raw),section={version:1 as const,active:[item],archived:[],recovery:[]}
 expect(recordFor(item)).toBeUndefined()
 expect(protectedRecordFor(item)?.record.version).toBe(6)
 expect(await captureOutcomeSection(full,map,crypto)).toEqual(section)
 expect((await planTemperatureOutcomeRestore(map,map,section,crypto,map)).writes).toEqual([item])
 expect((await planTemperatureOutcomeRestore(full,full,section,crypto,map)).writes).toEqual([])
 const changed=new Map(map).set(LOGS,JSON.stringify([{...c,notes:'later'},s]))
 expect(await classifyOutcomeEntry(item,changed,crypto)).toBe('recovery')
 await expect(planTemperatureOutcomeRestore(map,changed,section,crypto,map)).rejects.toThrow()
 const tombstone=new Map(map).set(DELETED,JSON.stringify({[c.id]:c.createdAt}))
 expect(await captureOutcomeSection(new Map(tombstone).set(key,item.raw),tombstone,crypto)).toEqual({version:1,active:[],archived:[item],recovery:[]})
 const dormant={...item,raw:JSON.stringify({version:1,lifecycle:'dormant',recordRaw:plan.raw})}
 expect(await captureOutcomeSection(new Map(map).set(key,dormant.raw),map,crypto)).toEqual({version:1,active:[],archived:[],recovery:[dormant]})
 const opaque={...item,raw:'{"future":true}'}
 expect(await captureOutcomeSection(new Map(map).set(key,opaque.raw),map,crypto)).toEqual({version:1,active:[],archived:[],recovery:[opaque]})
})


it('old complete snapshot without explicit marker remains transient; actual selection is not the plan',()=>{
 const old=(row:BrewLog):BrewLog=>{const copy=structuredClone(row);delete copy.provenance!.fields!.waterSnapshot;return copy}
 expect(freshSweetnessOutcome(pair,answers,snapshot(old(s),c))).toBeUndefined();expect(freshSweetnessOutcome(pair,answers,snapshot(s,old(c)))).toBeUndefined()
 const different={...water,gh:70}
 const a=cup('s',93,s.createdAt,{waterSnapshot:different}),b=cup('c',94,c.createdAt,{waterSnapshot:different})
 expect(a.waterPlan).toEqual(water);expect(a.waterSnapshot).toEqual(different)
 expect(freshSweetnessOutcome(pair,answers,snapshot(a,b))).toBeUndefined()
 const changed=cup('c',94,c.createdAt,{steps:[{duration:50,pourTo:45},{duration:40,pourTo:150},{duration:90,pourTo:250}]})
 expect(freshSweetnessOutcome(pair,answers,snapshot(s,changed))).toBeUndefined()
})
it('protected inner V6 passes unchanged through outer V3–V6 and opaque records reject ordinary import',async()=>{
 const {wrapOutcomeBackupJson,parseOutcomeBackupJson,outcomeFileSnapshot,planTemperatureOutcomeRestore}=await import('./backupTemperatureOutcomes')
 const {wrapBagBackup}=await import('../bagBackup'),{wrapEspressoBackup,parseEspressoBackup}=await import('../extraction/espresso/shotBackup')
 const plan=await planSweetnessOutcomeSave(request(),snapshot(),crypto);if(plan.kind!=='write')throw Error('write')
 const item={key,raw:JSON.stringify({version:1,lifecycle:'active',recordRaw:plan.raw})}
 const core={app:'brewmate',version:1,logs:[c,s],recipes:[c,s].map(row=>({...row,id:row.recipeId})),beans:[],sessions:[],deleted:{},grinderProfile:{grinder,calibration:{}},personal:{version:1,decisions:[],trialSources:[{recipeId:c.recipeId,logId:s.id,logCreatedAt:s.createdAt}],cva:[]}}
 const section={version:1 as const,active:[item],archived:[],recovery:[]}
 const v3=wrapOutcomeBackupJson(JSON.stringify(core),section),map=outcomeFileSnapshot(parseOutcomeBackupJson(v3).core)
 expect((await planTemperatureOutcomeRestore(map,map,section,crypto,map)).writes).toEqual([item])
 const ledger=JSON.stringify([{kind:'open',bag:'bag',bean:'lot',initialMg:20000}])
 const shot={id:'shot',recordedAt:100,source:'user_reported',doseG:18,beverageG:36,seconds:null,tdsPercent:null,context:{version:1,lot:{id:'lot',name:'Test',createdAt:1}}}
 const shots=JSON.stringify({version:2,shots:[shot]})
 const linkedLedger=JSON.stringify([...JSON.parse(ledger),{kind:'espresso',bag:'bag',revision:0,shotId:shot.id,recordedAt:shot.recordedAt,bean:'lot',lotCreatedAt:1,actualMg:18000}])
 const v4=wrapBagBackup(v3,ledger),v5=wrapEspressoBackup(v4,shots),v6=wrapEspressoBackup(v3,shots,linkedLedger)
 for(const wire of [v3,v4,v5,v6])expect(parseEspressoBackup(wire).outcomes).toEqual(section)
 expect(JSON.parse(v4).wire).toBe(v3);expect(JSON.parse(v5).wire).toBe(v4);expect(JSON.parse(v6).wire).toBe(v3)
 const opaque={key,raw:' {"future":true,"version":99}\n'}
 const recover=wrapOutcomeBackupJson(JSON.stringify(core),{version:1,active:[],archived:[],recovery:[opaque]})
 for(const wire of [recover,wrapBagBackup(recover,ledger),wrapEspressoBackup(recover,shots),wrapEspressoBackup(recover,shots,linkedLedger)])expect(()=>parseEspressoBackup(wire)).toThrow()
 expect(JSON.parse(recover).data.temperatureOutcomes.recovery).toEqual([opaque])
})

it('durable V6 rejects ambiguous, range, negative or wrong-unit grinder settings without altering transient comparison',()=>{
 for(const setting of ['не знаю','примерно 24 клика','24–25 клика','???','-10','24 мкм','24.5 клика']){
  const a=cup('s',93,s.createdAt,{grind:{...s.grind!,setting}}),b=cup('c',94,c.createdAt,{grind:{...c.grind!,setting}})
  expect(freshSweetnessOutcome(pair,answers,snapshot(a,b)),setting).toBeUndefined()
 }
 expect(freshSweetnessOutcome(pair,answers,snapshot())).toBeDefined()
 const drogheria={...grinder,id:'eureka-drogheria'}
 for(const [setting,valid] of [['6,1 дел.',true],['6.1',true],['6.1 мкм',false],['примерно 6.1',false],['-6.1',false]] as const){
  const a=cup('s',93,s.createdAt,{grind:{...s.grind!,grinder:drogheria,setting}}),b=cup('c',94,c.createdAt,{grind:{...c.grind!,grinder:drogheria,setting}})
  const map=snapshot(a,b).set(GRINDER,JSON.stringify({grinder:drogheria,calibration:{}}))
  expect(!!freshSweetnessOutcome(pair,answers,map),setting).toBe(valid)
 }
})

it.each(['better','worse','same','unknown'] as const)('V6 genuine repeat candidate remains goal-specific for %s',async result=>{
 const {prepareTemperatureMemory,verifyTemperatureMemory,temperatureMemoryStillCurrent}=await import('./temperatureOutcomeMemory')
 const n=cup('n',93,c.createdAt+181000),map=snapshot().set(LOGS,JSON.stringify([n,c,s]))
 map.set(sourceKey(n.recipeId!),JSON.stringify([s.id,s.createdAt,'repeat']))
 map.set('brewmate.beans.v1',JSON.stringify([{id:s.beanId,roastDate:s.beanRoastDate}]))
 const plan=await planSweetnessOutcomeSave({...request(map),result},map,crypto);if(plan.kind!=='write')throw Error('write')
 map.set(key,JSON.stringify({version:1,lifecycle:'active',recordRaw:plan.raw}))
 expect(prepareTemperatureMemory(n,'low-sweetness',{},map)).toEqual({kind:'waiting'})
 const flow={flow:'normal' as const},candidate=prepareTemperatureMemory(n,'low-sweetness',flow,map)
 expect(candidate.kind).toBe('candidate');if(candidate.kind!=='candidate')throw Error(candidate.kind)
 expect(candidate.record).toMatchObject({version:6,result});expect(await verifyTemperatureMemory(candidate,crypto)).toBe(true)
 expect(temperatureMemoryStillCurrent(candidate,n,'low-sweetness',flow,map)).toBe(true)
 expect(temperatureMemoryStillCurrent(candidate,n,'bitter',flow,map)).toBe(false)
 expect(prepareTemperatureMemory(n,'bitter',flow,map)).toEqual({kind:'none'})
 expect(prepareTemperatureMemory(n,'low-sweetness',{flow:'slow'},map)).toEqual({kind:'blocked'})
 const wrong=cup('n',93,n.createdAt,{waterSnapshot:{...water,gh:70}})
 expect(prepareTemperatureMemory(wrong,'low-sweetness',flow,new Map(map).set(LOGS,JSON.stringify([wrong,c,s])))).toEqual({kind:'blocked'})
 expect(temperatureMemoryStillCurrent(candidate,n,'low-sweetness',flow,new Map(map).set(link,'[]'))).toBe(false)
 expect(prepareTemperatureMemory(n,'low-sweetness',flow,new Map(map).set(key,'{"future":true}'))).toEqual({kind:'blocked'})
})

it('pre-marker V60 V1–V3 outcome records and exact log bytes remain active and restore intact',async()=>{
 const {brewObservationKey}=await import('./brewObservation'),{freshOutcomeComparison,classifyOutcomeEntry,captureOutcomeSection,planTemperatureOutcomeRestore,storedOutcomeRaw}=await import('./backupTemperatureOutcomes')
 const {planOutcomeSave}=await import('./temperatureOutcome'),{freshStrengthOutcome,planStrengthOutcomeSave}=await import('./strengthOutcome')
 const old=(row:BrewLog):BrewLog=>{const copy=structuredClone(row);delete copy.provenance!.fields!.waterSnapshot;return copy}
 const report={flow:'normal' as const,finish:'with-timer' as const,pourCount:3,pouringDurationS:180}
 const a=old(cup('s',93,s.createdAt)),b=old(cup('c',92,c.createdAt)),d=old(cup('c',93,c.createdAt,{doseG:14.3}))
 for(const goal of ['bitter','astringent','too-strong'] as const){
  const child=goal==='too-strong'?d:b,map=snapshot(a,child)
  const oldBytes=map.get(LOGS),legacyPair={source:anchor(a),child:anchor(child)}
  let item:{key:string;raw:string}
  if(goal==='too-strong'){
   for(const row of [a,child])map.set(brewObservationKey(row)!,JSON.stringify({version:1,source:'user_reported',recordedAtMs:row.createdAt,cup:anchor(row),context:{method:'v60',recipeId:row.recipeId,durationS:row.durationS,durationSource:row.provenance?.fields?.durationS??null},answers:report}))
   const pair={...legacyPair,axis:'doseG' as const,goal},fresh=freshStrengthOutcome(pair,report,map);if(!fresh)throw Error('legacy V3 fresh')
   const planned=await planStrengthOutcomeSave({pair,answers:report,confirmed:true,confirmation:fresh.confirmation,result:'better',recordedAt:child.createdAt+1,expectedRaw:null},map,crypto);if(planned.kind!=='write')throw Error('legacy V3 write')
   item={key:planned.key,raw:JSON.stringify({version:1,lifecycle:'active',recordRaw:planned.raw})}
  }else{
   const fresh=freshOutcomeComparison({...legacyPair,goal},report,map);if(!fresh)throw Error('legacy temperature fresh')
   const planned=await planOutcomeSave({basis:fresh.basis,result:'better',confirmed:true,recordedAt:child.createdAt+1,expectedRaw:null},crypto);if(planned.kind!=='write')throw Error('legacy temperature write')
   item={key:planned.key,raw:storedOutcomeRaw(planned.raw,'active')}
  }
  expect(await classifyOutcomeEntry(item,map,crypto)).toBe('active')
  const full=new Map(map).set(item.key,item.raw),section={version:1 as const,active:[item],archived:[],recovery:[]}
  expect(await captureOutcomeSection(full,map,crypto)).toEqual(section)
  expect((await planTemperatureOutcomeRestore(map,map,section,crypto,map)).writes).toEqual([item])
  expect(map.get(LOGS)).toBe(oldBytes);expect(full.get(LOGS)).toBe(oldBytes)
 }
})
