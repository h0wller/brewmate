import {expect,it} from 'vitest'
import type {BrewLog} from '../types'
import {createBrewLogProvenance} from './provenance'
import {sourceKey} from './cupDecision'
import {freshMoccaOutcome,guardMoccaOutcomeWrite,moccaOutcomeKey,parseMoccaOutcome,planMoccaOutcomeSave,verifyMoccaOutcome,type MoccaStrengthPair} from './moccamasterStrengthOutcome'
import {parseStrengthOutcome} from './strengthOutcome'
import {parseGoalTemperatureOutcome,outcomeDigest} from './temperatureOutcome'
const grinder={id:'timemore-c3-esp',label:'Своя',profileId:'11111111-1111-4111-8111-111111111111'}
const water={name:'Мой профиль',gh:60,alkalinity:30,tds:100}
function cup(id:string,doseG:number,createdAt:number,patch:Partial<BrewLog>={}):BrewLog{
 const row:BrewLog={id,recipeId:'recipe-'+id,title:'Moccamaster',method:'moccamaster',beanId:'bean',beanRoastDate:'2026-10-10',doseG,waterG:500,tempC:93,grind:{grinder,setting:'24 клика',size:'medium'},waterPlan:water,waterSnapshot:water,steps:[{duration:300,pourTo:500}],createdAt,updatedAt:createdAt,startedAt:createdAt-300000,durationS:300,...patch}
 return {...row,provenance:createBrewLogProvenance(row,row.createdAt)}
}
const s=cup('s',30,1700000000000),c=cup('c',28.5,s.createdAt+301000),anchor=(v:BrewLog)=>({logId:v.id,createdAt:v.createdAt,startedAt:v.startedAt})
const pair:MoccaStrengthPair={source:anchor(s),child:anchor(c),method:'moccamaster',axis:'doseG',goal:'too-strong'}
const attestation={sourceGoalConfirmed:true,samePreparationConfirmed:true} as const
const key=moccaOutcomeKey(pair)!,link=sourceKey(c.recipeId!),LOGS='brewmate.logs.v1',DELETED='brewmate.deleted.v1',GRINDER='brewmate.grinder.v1'
const snapshot=(a=s,b=c)=>new Map([[LOGS,JSON.stringify([b,a])],[DELETED,'{}'],[GRINDER,JSON.stringify({grinder,calibration:{}})],[link,JSON.stringify([s.id,s.createdAt])]])
const crypto=globalThis.crypto.subtle
function request(map=snapshot()){
 const fresh=freshMoccaOutcome(pair,attestation,map);if(!fresh)throw Error('missing eligible pair')
 return {pair,attestation,confirmed:true,confirmation:fresh.confirmation,result:'better' as const,recordedAt:c.createdAt+1,expectedRaw:null}
}
it.each(['better','worse','same','unknown'] as const)('explicit %s, exact machine wire and idempotent raw',async result=>{
 const map=snapshot(),before=new Map(map),req={...request(map),result},fresh=freshMoccaOutcome(pair,attestation,map)!
 const plan=await planMoccaOutcomeSave(req,map,crypto);expect(plan.kind).toBe('write');if(plan.kind!=='write')throw Error('write')
 expect(parseMoccaOutcome(plan.raw,key)).toMatchObject({version:4,pair,attestation,result,witness:{schema:4,digest:await outcomeDigest(fresh.canonical,crypto)}})
 expect(parseStrengthOutcome(plan.raw,key)).toBeNull();expect(parseGoalTemperatureOutcome(plan.raw)).toBeNull()
 expect(await verifyMoccaOutcome(plan.raw,key,map,crypto)).toBe(true);expect(guardMoccaOutcomeWrite(plan,map,null)).toBe(true)
 const existing=new Map(map).set(key,plan.raw)
 expect(await planMoccaOutcomeSave({...req,expectedRaw:plan.raw,recordedAt:c.createdAt+2},existing,crypto)).toMatchObject({kind:'unchanged',raw:plan.raw})
 expect(await planMoccaOutcomeSave({...req,expectedRaw:plan.raw,result:result==='better'?'worse':'better'},existing,crypto)).toEqual({kind:'reject'})
 expect(await planMoccaOutcomeSave({...req,result:'skip',confirmed:false},map,crypto)).toEqual({kind:'skip'})
 expect(await planMoccaOutcomeSave({...req,confirmed:false},map,crypto)).toEqual({kind:'reject'});expect(map).toEqual(before)
})
it('strict wire, matching anchors and independent affirmative claims',async()=>{
 const map=snapshot(),req=request(map),plan=await planMoccaOutcomeSave(req,map,crypto);if(plan.kind!=='write')throw Error('write')
 const value=JSON.parse(plan.raw)
 for(const invalid of [{...value,extra:true},{...value,version:3},{...value,source:'measured'},{...value,confirmed:false},{...value,result:'skip'},
 {...value,pair:{...pair,method:'v60'}},{...value,pair:{...pair,axis:'tempC'}},{...value,pair:{...pair,child:pair.source}},
 {...value,attestation:{sourceGoalConfirmed:false,samePreparationConfirmed:true}},{...value,attestation:{sourceGoalConfirmed:true,samePreparationConfirmed:false}},
 {...value,attestation:{...attestation,flow:'normal'}},{...value,recordedAt:c.createdAt-1},{...value,witness:{...value.witness,schema:3}},{...value,witness:{...value.witness,digest:'not a digest'}}])expect(parseMoccaOutcome(JSON.stringify(invalid),key)).toBeNull()
 expect(parseMoccaOutcome(plan.raw,key+'bad')).toBeNull();expect(parseMoccaOutcome(plan.raw.replace('"confirmed":true','"confirmed":true,"confirmed":true'),key)).toBeNull()
})
it('never promotes legacy, partial, unlike actual, edited or changed-context cups',()=>{
 const partial={name:'Only TDS',tds:20}
 for(const [a,b] of [[cup('s',30,s.createdAt,{waterSnapshot:undefined}),cup('c',28.5,c.createdAt,{waterSnapshot:undefined})],
 [cup('s',30,s.createdAt,{waterSnapshot:partial}),cup('c',28.5,c.createdAt,{waterSnapshot:partial})],[s,cup('c',28.5,c.createdAt,{waterSnapshot:{...water,gh:70}})],
 [s,{...c,provenance:undefined}],[s,{...c,updatedAt:c.createdAt+1}],[s,cup('c',28.5,c.createdAt,{waterSnapshot:undefined})]]){
  expect(freshMoccaOutcome(pair,attestation,snapshot(a,b))).toBeUndefined()
 }
 const marked=snapshot();marked.set(DELETED,JSON.stringify({[c.id]:c.createdAt}));expect(freshMoccaOutcome(pair,attestation,marked)).toBeUndefined()
 const stale=snapshot();stale.delete(link);expect(freshMoccaOutcome(pair,attestation,stale)).toBeUndefined()
 const dup=snapshot();dup.set(LOGS,JSON.stringify([c,s,c]));expect(freshMoccaOutcome(pair,attestation,dup)).toBeUndefined()
})
it('verify and write guards reject changed raw after digest preparation',async()=>{
 const map=snapshot(),plan=await planMoccaOutcomeSave(request(map),map,crypto);if(plan.kind!=='write')throw Error('write')
 for(const changed of [new Map(map).set(LOGS,JSON.stringify([{...c,notes:'changed'},s])),new Map(map).set(link,JSON.stringify([s.id,s.createdAt,'repeat'])),new Map(map).set(GRINDER,JSON.stringify({grinder:{...grinder,label:'Changed'},calibration:{}}))]){
  expect(guardMoccaOutcomeWrite(plan,changed,null)).toBe(false);expect(await verifyMoccaOutcome(plan.raw,key,changed,crypto)).toBe(false)
 }
})

it('protected envelope: exact active export, recovery and covered archive remain distinct',async()=>{
 const {captureOutcomeSection,classifyOutcomeEntry,planTemperatureOutcomeRestore,recordFor,protectedRecordFor}=await import('./backupTemperatureOutcomes')
 const map=snapshot(),plan=await planMoccaOutcomeSave(request(map),map,crypto);if(plan.kind!=='write')throw Error('write')
 const item={key,raw:'  '+JSON.stringify({version:1,lifecycle:'active',recordRaw:plan.raw},null,2)+'\n'}
 const full=new Map(map).set(key,item.raw),section={version:1 as const,active:[item],archived:[],recovery:[]}
 expect(recordFor(item)).toBeUndefined()
 expect(protectedRecordFor(item)?.record.version).toBe(4)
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

it.each(['better','worse','same','unknown'] as const)('recorded machine history %s requires genuine repeat, fresh proof and same water',async result=>{
 const {prepareTemperatureMemory,verifyTemperatureMemory,temperatureMemoryStillCurrent}=await import('./temperatureOutcomeMemory')
 const n=cup('n',30,c.createdAt+301000)
 const map=snapshot();map.set(LOGS,JSON.stringify([n,c,s]));map.set(sourceKey(n.recipeId!),JSON.stringify([s.id,s.createdAt,'repeat']))
 map.set('brewmate.beans.v1',JSON.stringify([{id:s.beanId,roastDate:s.beanRoastDate}]))
 const plan=await planMoccaOutcomeSave({...request(map),result},map,crypto);if(plan.kind!=='write')throw Error('write')
 map.set(key,JSON.stringify({version:1,lifecycle:'active',recordRaw:plan.raw}))
 const candidate=prepareTemperatureMemory(n,'too-strong',{},map)
 expect(candidate.kind).toBe('candidate');if(candidate.kind!=='candidate')throw Error(candidate.kind)
 expect(candidate.record).toMatchObject({version:4,result})
 expect(candidate.seen).toBe('[]')
 expect(await verifyTemperatureMemory(candidate,crypto)).toBe(true)
 expect(temperatureMemoryStillCurrent(candidate,n,'too-strong',{},map)).toBe(true)
 expect(prepareTemperatureMemory(n,'bitter',{},map)).toEqual({kind:'none'})
 expect(prepareTemperatureMemory(n,'too-strong',{finish:'timer-left-running'},map)).toEqual({kind:'blocked'})
 expect(prepareTemperatureMemory(n,'too-strong',{flow:'slow'},map)).toEqual({kind:'blocked'})
 const changed=cup('n',30,n.createdAt,{waterSnapshot:{...water,gh:70}})
 expect(prepareTemperatureMemory(changed,'too-strong',{},new Map(map).set(LOGS,JSON.stringify([changed,c,s])))).toEqual({kind:'none'})
 const unknown=cup('n',30,n.createdAt,{waterSnapshot:undefined})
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

it('two genuine conflicting machine outcomes for the same source do not pick a winner',async()=>{
 const {prepareTemperatureMemory}=await import('./temperatureOutcomeMemory')
 const d=cup('d',28.5,c.createdAt+301000),n=cup('n',30,d.createdAt+301000)
 const map=snapshot();map.set(LOGS,JSON.stringify([n,d,c,s]))
 map.set(sourceKey(d.recipeId!),JSON.stringify([s.id,s.createdAt]));map.set(sourceKey(n.recipeId!),JSON.stringify([s.id,s.createdAt,'repeat']))
 map.set('brewmate.beans.v1',JSON.stringify([{id:s.beanId,roastDate:s.beanRoastDate}]))
 const first=await planMoccaOutcomeSave(request(map),map,crypto);if(first.kind!=='write')throw Error('first')
 map.set(key,JSON.stringify({version:1,lifecycle:'active',recordRaw:first.raw}))
 const secondPair={...pair,child:anchor(d)},fresh=freshMoccaOutcome(secondPair,attestation,map);if(!fresh)throw Error('second')
 const second=await planMoccaOutcomeSave({pair:secondPair,attestation,confirmation:fresh.confirmation,confirmed:true,result:'worse',expectedRaw:null,recordedAt:d.createdAt+1},map,crypto)
 if(second.kind!=='write')throw Error('second write')
 map.set(second.key,JSON.stringify({version:1,lifecycle:'active',recordRaw:second.raw}))
 expect(prepareTemperatureMemory(n,'too-strong',{},map)).toEqual({kind:'conflict'})
})
