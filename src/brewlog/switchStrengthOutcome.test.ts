import {expect,it} from 'vitest'
import type {BrewLog} from '../types'
import {createBrewLogProvenance} from './provenance'
import {sourceKey} from './cupDecision'
import {freshSwitchOutcome,guardSwitchOutcomeWrite,switchOutcomeKey,parseSwitchOutcome,planSwitchOutcomeSave,verifySwitchOutcome,type SwitchStrengthPair} from './switchStrengthOutcome'
import {parseStrengthOutcome} from './strengthOutcome'
import {parseMoccaOutcome} from './moccamasterStrengthOutcome'
import {parseGoalTemperatureOutcome,outcomeDigest} from './temperatureOutcome'
const grinder={id:'timemore-c3-esp',label:'Своя',profileId:'11111111-1111-4111-8111-111111111111'}
const water={name:'Мой профиль',gh:60,alkalinity:30,tds:100}
function cup(id:string,doseG:number,createdAt:number,patch:Partial<BrewLog>={}):BrewLog{
 const row:BrewLog={id,recipeId:'recipe-'+id,title:'Switch',method:'hario-switch',beanId:'bean',beanRoastDate:'2026-10-10',doseG,waterG:383,tempC:93,grind:{grinder,setting:'24 клика',size:'medium'},waterPlan:water,waterSnapshot:water,steps:[{duration:120,pourTo:383,valve:'closed'},{duration:60,pourTo:383,valve:'open'}],createdAt,updatedAt:createdAt,startedAt:createdAt-180000,durationS:180,...patch}
 return {...row,provenance:createBrewLogProvenance(row,row.createdAt)}
}
const s=cup('s',23,1700000000000),c=cup('c',21.8,s.createdAt+181000),anchor=(v:BrewLog)=>({logId:v.id,createdAt:v.createdAt,startedAt:v.startedAt})
const pair:SwitchStrengthPair={source:anchor(s),child:anchor(c),method:'hario-switch',axis:'doseOnlyG',goal:'too-strong'}
const attestation={sourceGoalConfirmed:true,samePreparationConfirmed:true} as const
const key=switchOutcomeKey(pair)!,link=sourceKey(c.recipeId!),LOGS='brewmate.logs.v1',DELETED='brewmate.deleted.v1',GRINDER='brewmate.grinder.v1'
const snapshot=(a=s,b=c)=>new Map([[LOGS,JSON.stringify([b,a])],[DELETED,'{}'],[GRINDER,JSON.stringify({grinder,calibration:{}})],[link,JSON.stringify([s.id,s.createdAt])]])
const crypto=globalThis.crypto.subtle
function request(map=snapshot()){
 const fresh=freshSwitchOutcome(pair,attestation,map);if(!fresh)throw Error('missing eligible pair')
 return {pair,attestation,confirmed:true,confirmation:fresh.confirmation,result:'better' as const,recordedAt:c.createdAt+1,expectedRaw:null}
}
it.each(['better','worse','same','unknown'] as const)('explicit %s, exact Switch wire and idempotent raw',async result=>{
 const map=snapshot(),before=new Map(map),req={...request(map),result},fresh=freshSwitchOutcome(pair,attestation,map)!
 const plan=await planSwitchOutcomeSave(req,map,crypto);expect(plan.kind).toBe('write');if(plan.kind!=='write')throw Error('write')
 expect(parseSwitchOutcome(plan.raw,key)).toMatchObject({version:5,pair,attestation,result,witness:{schema:5,digest:await outcomeDigest(fresh.canonical,crypto)}})
 expect(parseMoccaOutcome(plan.raw,key)).toBeNull();expect(parseStrengthOutcome(plan.raw,key)).toBeNull();expect(parseGoalTemperatureOutcome(plan.raw)).toBeNull()
 expect(await verifySwitchOutcome(plan.raw,key,map,crypto)).toBe(true);expect(guardSwitchOutcomeWrite(plan,map,null)).toBe(true)
 const existing=new Map(map).set(key,plan.raw)
 expect(await planSwitchOutcomeSave({...req,expectedRaw:plan.raw,recordedAt:c.createdAt+2},existing,crypto)).toMatchObject({kind:'unchanged',raw:plan.raw})
 expect(await planSwitchOutcomeSave({...req,expectedRaw:plan.raw,result:result==='better'?'worse':'better'},existing,crypto)).toEqual({kind:'reject'})
 expect(await planSwitchOutcomeSave({...req,result:'skip',confirmed:false},map,crypto)).toEqual({kind:'skip'})
 expect(await planSwitchOutcomeSave({...req,confirmed:false},map,crypto)).toEqual({kind:'reject'});expect(map).toEqual(before)
})
it('strict wire, matching anchors and independent affirmative claims',async()=>{
 const map=snapshot(),req=request(map),plan=await planSwitchOutcomeSave(req,map,crypto);if(plan.kind!=='write')throw Error('write')
 const value=JSON.parse(plan.raw)
 for(const invalid of [{...value,extra:true},{...value,version:3},{...value,source:'measured'},{...value,confirmed:false},{...value,result:'skip'},
 {...value,pair:{...pair,method:'moccamaster'}},{...value,pair:{...pair,axis:'doseG'}},{...value,pair:{...pair,method:'v60'}},{...value,pair:{...pair,axis:'tempC'}},{...value,pair:{...pair,child:pair.source}},
 {...value,attestation:{sourceGoalConfirmed:false,samePreparationConfirmed:true}},{...value,attestation:{sourceGoalConfirmed:true,samePreparationConfirmed:false}},
 {...value,attestation:{...attestation,flow:'normal'}},{...value,recordedAt:c.createdAt-1},{...value,witness:{...value.witness,schema:3}},{...value,witness:{...value.witness,digest:'not a digest'}}])expect(parseSwitchOutcome(JSON.stringify(invalid),key)).toBeNull()
 expect(parseSwitchOutcome(plan.raw,key+'bad')).toBeNull();expect(parseSwitchOutcome(plan.raw.replace('"confirmed":true','"confirmed":true,"confirmed":true'),key)).toBeNull()
})
it('never promotes legacy, partial, unlike actual, edited or changed-context cups',()=>{
 const partial={name:'Only TDS',tds:20}
 for(const [a,b] of [[cup('s',23,s.createdAt,{waterSnapshot:undefined}),cup('c',21.8,c.createdAt,{waterSnapshot:undefined})],
 [cup('s',23,s.createdAt,{waterSnapshot:partial}),cup('c',21.8,c.createdAt,{waterSnapshot:partial})],[s,cup('c',21.8,c.createdAt,{waterSnapshot:{...water,gh:70}})],
 [s,{...c,provenance:undefined}],[s,{...c,updatedAt:c.createdAt+1}],[s,cup('c',21.8,c.createdAt,{waterSnapshot:undefined})]]){
  expect(freshSwitchOutcome(pair,attestation,snapshot(a,b))).toBeUndefined()
 }
 const marked=snapshot();marked.set(DELETED,JSON.stringify({[c.id]:c.createdAt}));expect(freshSwitchOutcome(pair,attestation,marked)).toBeUndefined()
 const stale=snapshot();stale.delete(link);expect(freshSwitchOutcome(pair,attestation,stale)).toBeUndefined()
 const dup=snapshot();dup.set(LOGS,JSON.stringify([c,s,c]));expect(freshSwitchOutcome(pair,attestation,dup)).toBeUndefined()
})
it('verify and write guards reject changed raw after digest preparation',async()=>{
 const map=snapshot(),plan=await planSwitchOutcomeSave(request(map),map,crypto);if(plan.kind!=='write')throw Error('write')
 for(const changed of [new Map(map).set(LOGS,JSON.stringify([{...c,notes:'changed'},s])),new Map(map).set(link,JSON.stringify([s.id,s.createdAt,'repeat'])),new Map(map).set(GRINDER,JSON.stringify({grinder:{...grinder,label:'Changed'},calibration:{}}))]){
  expect(guardSwitchOutcomeWrite(plan,changed,null)).toBe(false);expect(await verifySwitchOutcome(plan.raw,key,changed,crypto)).toBe(false)
 }
})

it('protected envelope: exact active export, recovery and covered archive remain distinct',async()=>{
 const {captureOutcomeSection,classifyOutcomeEntry,planTemperatureOutcomeRestore,recordFor,protectedRecordFor}=await import('./backupTemperatureOutcomes')
 const map=snapshot(),plan=await planSwitchOutcomeSave(request(map),map,crypto);if(plan.kind!=='write')throw Error('write')
 const item={key,raw:'  '+JSON.stringify({version:1,lifecycle:'active',recordRaw:plan.raw},null,2)+'\n'}
 const full=new Map(map).set(key,item.raw),section={version:1 as const,active:[item],archived:[],recovery:[]}
 expect(recordFor(item)).toBeUndefined()
 expect(protectedRecordFor(item)?.record.version).toBe(5)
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
 expect(freshSwitchOutcome(pair,attestation,snapshot(old(s),c))).toBeUndefined();expect(freshSwitchOutcome(pair,attestation,snapshot(s,old(c)))).toBeUndefined()
 const different={...water,gh:70}
 const a=cup('s',23,s.createdAt,{waterSnapshot:different}),b=cup('c',21.8,c.createdAt,{waterSnapshot:different})
 expect(a.waterPlan).toEqual(water);expect(a.waterSnapshot).toEqual(different)
 expect(freshSwitchOutcome(pair,attestation,snapshot(a,b))).toBeDefined()
 const changed=cup('c',21.8,c.createdAt,{steps:[{duration:120,pourTo:383,valve:'open'},{duration:60,pourTo:383,valve:'closed'}]})
 expect(freshSwitchOutcome(pair,attestation,snapshot(s,changed))).toBeUndefined()
})
it('protected inner V5 passes unchanged through outer V3–V6 and opaque records reject ordinary import',async()=>{
 const {wrapOutcomeBackupJson,parseOutcomeBackupJson,outcomeFileSnapshot,planTemperatureOutcomeRestore}=await import('./backupTemperatureOutcomes')
 const {wrapBagBackup}=await import('../bagBackup'),{wrapEspressoBackup,parseEspressoBackup}=await import('../extraction/espresso/shotBackup')
 const plan=await planSwitchOutcomeSave(request(),snapshot(),crypto);if(plan.kind!=='write')throw Error('write')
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

it('durable V5 rejects ambiguous, range, negative or wrong-unit grinder settings without altering transient comparison',()=>{
 for(const setting of ['не знаю','примерно 24 клика','24–25 клика','???','-10','24 мкм','24.5 клика']){
  const a=cup('s',23,s.createdAt,{grind:{...s.grind!,setting}}),b=cup('c',21.8,c.createdAt,{grind:{...c.grind!,setting}})
  expect(freshSwitchOutcome(pair,attestation,snapshot(a,b)),setting).toBeUndefined()
 }
 expect(freshSwitchOutcome(pair,attestation,snapshot())).toBeDefined()
 const drogheria={...grinder,id:'eureka-drogheria'}
 for(const [setting,valid] of [['6,1 дел.',true],['6.1',true],['6.1 мкм',false],['примерно 6.1',false],['-6.1',false]] as const){
  const a=cup('s',23,s.createdAt,{grind:{...s.grind!,grinder:drogheria,setting}}),b=cup('c',21.8,c.createdAt,{grind:{...c.grind!,grinder:drogheria,setting}})
  const map=snapshot(a,b).set(GRINDER,JSON.stringify({grinder:drogheria,calibration:{}}))
  expect(!!freshSwitchOutcome(pair,attestation,map),setting).toBe(valid)
 }
})

it.each(['better','worse','same','unknown'] as const)('recorded Switch history %s requires genuine repeat, fresh proof and same water',async result=>{
 const {prepareTemperatureMemory,verifyTemperatureMemory,temperatureMemoryStillCurrent}=await import('./temperatureOutcomeMemory')
 const n=cup('n',23,c.createdAt+181000)
 const map=snapshot();map.set(LOGS,JSON.stringify([n,c,s]));map.set(sourceKey(n.recipeId!),JSON.stringify([s.id,s.createdAt,'repeat']))
 map.set('brewmate.beans.v1',JSON.stringify([{id:s.beanId,roastDate:s.beanRoastDate}]))
 const plan=await planSwitchOutcomeSave({...request(map),result},map,crypto);if(plan.kind!=='write')throw Error('write')
 map.set(key,JSON.stringify({version:1,lifecycle:'active',recordRaw:plan.raw}))
 const candidate=prepareTemperatureMemory(n,'too-strong',{},map)
 expect(candidate.kind).toBe('candidate');if(candidate.kind!=='candidate')throw Error(candidate.kind)
 expect(candidate.record).toMatchObject({version:5,result})
 expect(JSON.parse(candidate.seen)).toMatchObject([{id:c.id}])
 expect(await verifyTemperatureMemory(candidate,crypto)).toBe(true)
 expect(temperatureMemoryStillCurrent(candidate,n,'too-strong',{},map)).toBe(true)
 expect(prepareTemperatureMemory(n,'bitter',{},map)).toEqual({kind:'none'})
 expect(prepareTemperatureMemory(n,'too-strong',{finish:'timer-left-running'},map)).toEqual({kind:'blocked'})
 expect(prepareTemperatureMemory(n,'too-strong',{flow:'slow'},map)).toEqual({kind:'blocked'})
 const changed=cup('n',23,n.createdAt,{waterSnapshot:{...water,gh:70}})
 expect(prepareTemperatureMemory(changed,'too-strong',{},new Map(map).set(LOGS,JSON.stringify([changed,c,s])))).toEqual({kind:'none'})
 const unknown=cup('n',23,n.createdAt,{waterSnapshot:undefined})
 expect(prepareTemperatureMemory(unknown,'too-strong',{},new Map(map).set(LOGS,JSON.stringify([unknown,c,s])))).toEqual({kind:'blocked'})
 const stale=new Map(map).set(LOGS,JSON.stringify([n,{...c,notes:'later'},s]))
 const staleCandidate=prepareTemperatureMemory(n,'too-strong',{},stale)
 expect(staleCandidate.kind==='candidate'&&await verifyTemperatureMemory(staleCandidate,crypto)).toBe(false)
 expect(temperatureMemoryStillCurrent(candidate,n,'too-strong',{},stale)).toBe(false)
 const edited=new Map(map).set(sourceKey(n.recipeId!),JSON.stringify([s.id,s.createdAt]))
 expect(temperatureMemoryStillCurrent(candidate,n,'too-strong',{},edited)).toBe(false)
 const malformed=new Map(map).set(key,'{"future":true}')
 expect(prepareTemperatureMemory(n,'too-strong',{},malformed)).toEqual({kind:'blocked'})
})

it('two genuine conflicting Switch outcomes for the same source do not pick a winner',async()=>{
 const {prepareTemperatureMemory}=await import('./temperatureOutcomeMemory')
 const d=cup('d',21.8,c.createdAt+181000),n=cup('n',23,d.createdAt+181000)
 const map=snapshot();map.set(LOGS,JSON.stringify([n,d,c,s]))
 map.set(sourceKey(d.recipeId!),JSON.stringify([s.id,s.createdAt]));map.set(sourceKey(n.recipeId!),JSON.stringify([s.id,s.createdAt,'repeat']))
 map.set('brewmate.beans.v1',JSON.stringify([{id:s.beanId,roastDate:s.beanRoastDate}]))
 const first=await planSwitchOutcomeSave(request(map),map,crypto);if(first.kind!=='write')throw Error('first')
 map.set(key,JSON.stringify({version:1,lifecycle:'active',recordRaw:first.raw}))
 const secondPair={...pair,child:anchor(d)},fresh=freshSwitchOutcome(secondPair,attestation,map);if(!fresh)throw Error('second')
 const second=await planSwitchOutcomeSave({pair:secondPair,attestation,confirmation:fresh.confirmation,confirmed:true,result:'worse',expectedRaw:null,recordedAt:d.createdAt+1},map,crypto)
 if(second.kind!=='write')throw Error('second write')
 map.set(second.key,JSON.stringify({version:1,lifecycle:'active',recordRaw:second.raw}))
 expect(prepareTemperatureMemory(n,'too-strong',{},map)).toEqual({kind:'conflict'})
})
