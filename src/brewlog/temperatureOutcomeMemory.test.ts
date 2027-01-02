import {expect,it} from 'vitest'
import type {BrewLog} from '../types'
import {createBrewLogProvenance} from './provenance'
import {sourceKey} from './cupDecision'
import {freshOutcomeComparison,storedOutcomeRaw} from './backupTemperatureOutcomes'
import {outcomeAnchor} from './temperatureOutcomeStorage'
import {freshStrengthOutcome,planStrengthOutcomeSave} from './strengthOutcome'
import {brewObservationKey} from './brewObservation'
import {planOutcomeSave,type TemperatureOutcome,type OutcomeBasis} from './temperatureOutcome'
import {prepareTemperatureMemory,temperatureMemoryStillCurrent,verifyTemperatureMemory} from './temperatureOutcomeMemory'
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
const report={flow:'normal' as const},answers={...report,finish:null,pourCount:null,pouringDurationS:null}
const snapshot=()=>new Map([[LOGS,JSON.stringify([n,c,s])],[DELETED,'{}'],[GRINDER,JSON.stringify({grinder,calibration:{}})],
  [BEANS,JSON.stringify([{id:'bean',roastDate:'2026-10-10'}])],[RECIPES,'[]'],[sourceKey(c.recipeId!),JSON.stringify([s.id,s.createdAt])],
  [sourceKey(n.recipeId!),JSON.stringify([s.id,s.createdAt,'repeat'])]])
async function record(map:Map<string,string>,result:TemperatureOutcome['result']='better',child=c,lifecycle:'active'|'dormant'|'archived'='active',reported:OutcomeBasis['answers']=answers,goal:'bitter'|'astringent'='bitter'){
  const pair={source:outcomeAnchor(s),child:outcomeAnchor(child),goal}
  const fresh=freshOutcomeComparison(pair,reported,map)
  if(!fresh)throw Error('fixture old comparator failed')
  const plan=await planOutcomeSave({basis:fresh.basis,result,confirmed:true,recordedAt:child.createdAt+1,expectedRaw:null},crypto.subtle)
  if(plan.kind!=='write')throw Error('fixture kernel failed')
  map.set(plan.key,storedOutcomeRaw(plan.raw,lifecycle));return plan.key
}
const candidate=(map:Map<string,string>,current=n)=>{
  const result=prepareTemperatureMemory(current,'bitter',report,map)
  if(result.kind!=='candidate')throw Error('Expected candidate: '+result.kind)
  return result
}
const edit=(map:Map<string,string>,id:string,fields:Partial<BrewLog>)=>{
  const rows=JSON.parse(map.get(LOGS)!) as BrewLog[],row=rows.find(value=>value.id===id)!
  Object.assign(row,fields);map.set(LOGS,JSON.stringify(rows));return row
}
it.each(['better','worse'] as const)('strict actual old pair and distinct current repeat, %s, only fresh digest proof can allow action',async result=>{
  const map=snapshot();await record(map,result)
  const before=JSON.stringify([...map]),value=candidate(map)
  expect(value.record.result).toBe(result);expect(value.current.id).toBe(n.id);expect(value.child.id).toBe(c.id)
  expect(temperatureMemoryStillCurrent(value,n,'bitter',report,map)).toBe(false)
  expect(await verifyTemperatureMemory(value,crypto.subtle)).toBe(true)
  expect(temperatureMemoryStillCurrent(value,n,'bitter',report,map)).toBe(true)
  expect(temperatureMemoryStillCurrent(value,n,'bitter',{...report,finish:'with-timer'},map)).toBe(false)
  expect(JSON.stringify([...map])).toBe(before)
})
it('missing, unknown, neutral, changed goal and inactive lifecycle never yield memory advice',async()=>{
  expect(prepareTemperatureMemory(n,'bitter',report,snapshot()).kind).toBe('none')
  for(const result of ['unknown','same'] as const){const map=snapshot();await record(map,result);expect(prepareTemperatureMemory(n,'bitter',report,map).kind).toBe('blocked')}
  for(const lifecycle of ['dormant','archived'] as const){const map=snapshot();await record(map,'better',c,lifecycle);expect(prepareTemperatureMemory(n,'bitter',report,map).kind).toBe('blocked')}
  const map=snapshot();await record(map);expect(prepareTemperatureMemory(n,'low-sweetness',report,map).kind).toBe('none')
  expect(prepareTemperatureMemory(n,'bitter',{},map).kind).toBe('waiting')
  expect(prepareTemperatureMemory(n,'bitter',{flow:'slow'},map).kind).toBe('blocked')
})
it('stale raw source, child, new cup, recipe list, and user answers refuse the verified action',async()=>{
  const map=snapshot();await record(map);const value=candidate(map);expect(await verifyTemperatureMemory(value,crypto.subtle)).toBe(true)
  for(const row of [s,c,n]){const changed=new Map(map);edit(changed,row.id,{notes:'changed'});expect(temperatureMemoryStillCurrent(value,n,'bitter',report,changed)).toBe(false)
    if(row===n)expect(prepareTemperatureMemory(n,'bitter',report,changed).kind).toBe('blocked')
    else{const stale=candidate(changed);expect(await verifyTemperatureMemory(stale,crypto.subtle)).toBe(false);expect(temperatureMemoryStillCurrent(stale,n,'bitter',report,changed)).toBe(false)}}
  const changed=new Map(map).set(RECIPES,'[{}]');expect(temperatureMemoryStillCurrent(value,n,'bitter',report,changed)).toBe(false)
  expect(temperatureMemoryStillCurrent(value,n,'bitter',{flow:'unknown'},map)).toBe(false)
})
it('changed new cup lot, water, grinder, anchor, actual timing or current bean identity prevent advice',async()=>{
  const map=snapshot();await record(map)
  for(const fields of [{beanId:'other'},{waterSnapshot:{...water,gh:80}},{grind:{...n.grind!,setting:'26 клика'}},{startedAt:n.startedAt+1},{durationS:780}] satisfies Partial<BrewLog>[]){
    const changed=new Map(map),row=edit(changed,n.id,fields);expect(prepareTemperatureMemory(row,'bitter',report,changed).kind).toBe('blocked')}
  const changed=new Map(map).set(BEANS,JSON.stringify([{id:'bean',roastDate:'2026-12-01'}]))
  expect(prepareTemperatureMemory(n,'bitter',report,changed).kind).toBe('blocked')
  const changedGrinder=new Map(map).set(GRINDER,JSON.stringify({grinder:{...grinder,profileId:'99999999-9999-4999-8999-999999999999'},calibration:{}}))
  expect(prepareTemperatureMemory(n,'bitter',report,changedGrinder).kind).toBe('blocked')
})
it('conflicting matching outcome, malformed raw, duplicates and tombstones do not pick a winner',async()=>{
  const map=snapshot();await record(map)
  const other=cup('other',92,c.createdAt+1000),conflict=new Map(map)
  conflict.set(LOGS,JSON.stringify([n,other,c,s]));conflict.set(sourceKey(other.recipeId!),JSON.stringify([s.id,s.createdAt]))
  await record(conflict,'worse',other)
  expect(prepareTemperatureMemory(n,'bitter',report,conflict).kind).toBe('blocked')
  const malformed=new Map(map).set('brewmate.temperature-outcome.future.bad','{}')
  expect(prepareTemperatureMemory(n,'bitter',report,malformed).kind).toBe('blocked')
  expect(prepareTemperatureMemory(n,'bitter',report,new Map(map).set(LOGS,JSON.stringify([n,n,c,s]))).kind).toBe('blocked')
  for(const row of [s,c,n])expect(prepareTemperatureMemory(n,'bitter',report,new Map(map).set(DELETED,JSON.stringify({[row.id]:row.createdAt}))).kind).toBe('blocked')
})
it('a different valid-looking digest does not authorize an action',async()=>{
  const map=snapshot(),key=await record(map),outer=JSON.parse(map.get(key)!),inner=JSON.parse(outer.recordRaw)
  inner.witness.digest='0'.repeat(64);outer.recordRaw=JSON.stringify(inner);map.set(key,JSON.stringify(outer))
  const value=candidate(map);expect(await verifyTemperatureMemory(value,crypto.subtle)).toBe(false)
  expect(temperatureMemoryStillCurrent(value,n,'bitter',report,map)).toBe(false)
})

it('a newly recorded retrospective verdict after N started is not prior guidance',async()=>{
  const map=snapshot(),key=await record(map),outer=JSON.parse(map.get(key)!),inner=JSON.parse(outer.recordRaw)
  inner.recordedAt=n.startedAt+1;outer.recordRaw=JSON.stringify(inner);map.set(key,JSON.stringify(outer))
  expect(prepareTemperatureMemory(n,'bitter',report,map).kind).toBe('blocked')
})
it('a blank current draft cannot conceal a known saved N report or old-context disagreement',async()=>{
  const map=snapshot();await record(map)
  const observationKey='brewmate.observation.v1.'+JSON.stringify([n.id,n.createdAt,n.startedAt])
  const stored=(count:number,pouringDurationS?:number)=>JSON.stringify({version:1,source:'user_reported',recordedAtMs:n.createdAt+1,cup:outcomeAnchor(n),
    context:{method:'v60',recipeId:n.recipeId,durationS:180,durationSource:n.provenance?.fields?.durationS??null},answers:{flow:'normal',pourCount:count,pouringDurationS}})
  // Use exact parsed storage through the real observation reader; a 5-pour
  // saved report contradicts the planned 3, even when draft count is absent.
  const corrected=new Map(map).set(observationKey,stored(3))
  expect(prepareTemperatureMemory(n,'bitter',report,corrected).kind).toBe('candidate')
  expect(prepareTemperatureMemory(n,'bitter',report,new Map(map).set(observationKey,stored(5))).kind).toBe('blocked')
  const known=snapshot();await record(known,'better',c,'active',{...answers,pourCount:3,pouringDurationS:30})
  expect(prepareTemperatureMemory(n,'bitter',report,new Map(known).set(observationKey,stored(3,30))).kind).toBe('candidate')
  expect(prepareTemperatureMemory(n,'bitter',report,new Map(known).set(observationKey,stored(3,40))).kind).toBe('blocked')
})


it.each(['better','worse','same','unknown'] as const)('goal-specific dry V2 %s only after the actual S/C/N snapshot and its own digest',async result=>{
  const map=snapshot();await record(map,result,c,'active',answers,'astringent')
  const value=prepareTemperatureMemory(n,'astringent',report,map)
  if(value.kind!=='candidate')throw Error('Expected dry candidate: '+value.kind)
  expect(value.record).toMatchObject({version:2,pair:{goal:'astringent'},result})
  expect(value.source.id).toBe(s.id);expect(value.child.id).toBe(c.id);expect(value.current.id).toBe(n.id)
  const before=JSON.stringify([...map]);expect(temperatureMemoryStillCurrent(value,n,'astringent',report,map)).toBe(false)
  expect(await verifyTemperatureMemory(value,crypto.subtle)).toBe(true)
  expect(temperatureMemoryStillCurrent(value,n,'astringent',report,map)).toBe(true)
  expect(temperatureMemoryStillCurrent(value,n,'bitter',report,map)).toBe(false)
  expect(temperatureMemoryStillCurrent(value,n,'astringent',{flow:'slow'},map)).toBe(false)
  expect(prepareTemperatureMemory(n,'bitter',report,map).kind).toBe('none')
  expect(JSON.stringify([...map])).toBe(before)
})
it('dry only-other-goal is neutral/manual, exact opposite goal proofs never select or relabel each other',async()=>{
  const map=snapshot(),bitterKey=await record(map,'worse')
  expect(prepareTemperatureMemory(n,'astringent',report,map).kind).toBe('other-goal')
  const dryKey=await record(map,'better',c,'active',answers,'astringent')
  const dry=prepareTemperatureMemory(n,'astringent',report,map),bitter=prepareTemperatureMemory(n,'bitter',report,map)
  if(dry.kind!=='candidate'||bitter.kind!=='candidate')throw Error('Expected independent goal candidates')
  expect([dry.key,dry.record.result,bitter.key,bitter.record.result]).toEqual([dryKey,'better',bitterKey,'worse'])
  expect(await verifyTemperatureMemory(dry,crypto.subtle)).toBe(true);expect(await verifyTemperatureMemory(bitter,crypto.subtle)).toBe(true)
  expect(temperatureMemoryStillCurrent(dry,n,'astringent',report,map)).toBe(true);expect(temperatureMemoryStillCurrent(dry,n,'bitter',report,map)).toBe(false)
  const outer=JSON.parse(map.get(bitterKey)!),inner=JSON.parse(outer.recordRaw);inner.witness.digest='0'.repeat(64);outer.recordRaw=JSON.stringify(inner)
  const bad=new Map(map).set(bitterKey,JSON.stringify(outer)),invalid=prepareTemperatureMemory(n,'astringent',report,bad)
  if(invalid.kind!=='candidate')throw Error('Expected unverified candidate')
  expect(await verifyTemperatureMemory(invalid,crypto.subtle)).toBe(false);expect(temperatureMemoryStillCurrent(invalid,n,'astringent',report,bad)).toBe(false)
})
it('dry known conflict, inactive, malformed, stale, deleted or future record cannot fall through as absent',async()=>{
  for(const lifecycle of ['dormant','archived'] as const){const map=snapshot();await record(map,'better',c,lifecycle,answers,'astringent');expect(prepareTemperatureMemory(n,'astringent',report,map).kind).toBe('blocked')}
  const map=snapshot(),key=await record(map,'better',c,'active',answers,'astringent')
  const conflict=new Map(map),other=cup('other-dry',92,c.createdAt+1000)
  conflict.set(LOGS,JSON.stringify([n,other,c,s]));conflict.set(sourceKey(other.recipeId!),JSON.stringify([s.id,s.createdAt]));await record(conflict,'worse',other,'active',answers,'astringent')
  expect(prepareTemperatureMemory(n,'astringent',report,conflict).kind).toBe('blocked')
  expect(prepareTemperatureMemory(n,'astringent',report,new Map(map).set(key,'{}')).kind).toBe('blocked')
  const outer=JSON.parse(map.get(key)!),inner=JSON.parse(outer.recordRaw);inner.recordedAt=n.startedAt;outer.recordRaw=JSON.stringify(inner)
  expect(prepareTemperatureMemory(n,'astringent',report,new Map(map).set(key,JSON.stringify(outer))).kind).toBe('blocked')
  const changed=new Map(map);edit(changed,n.id,{waterSnapshot:{...water,gh:80}});const changedN=JSON.parse(changed.get(LOGS)!)[0] as BrewLog
  expect(prepareTemperatureMemory(changedN,'astringent',report,changed).kind).toBe('blocked')
  expect(prepareTemperatureMemory(n,'astringent',report,new Map(map).set(DELETED,JSON.stringify({[c.id]:c.createdAt}))).kind).toBe('blocked')
  expect(prepareTemperatureMemory(n,'astringent',{flow:'slow'},map).kind).toBe('blocked')
  const stale=new Map(map);edit(stale,c.id,{notes:'changed dry reference'});const value=prepareTemperatureMemory(n,'astringent',report,stale)
  if(value.kind==='candidate'){expect(await verifyTemperatureMemory(value,crypto.subtle)).toBe(false);expect(temperatureMemoryStillCurrent(value,n,'astringent',report,stale)).toBe(false)}else expect(value.kind).toBe('blocked')
})

it('strict V3 dose result and mixed active V1 prove only their own verdict; stale and unknown context remain inert',async()=>{
  const dose={...cup('dose',93,c.createdAt+1000),doseG:14.3};const d={...dose,provenance:createBrewLogProvenance(dose,dose.createdAt)}
  // Keep the new child prior to N and its normal observations explicitly recorded.
  const newer=cup('new-repeat',93,d.createdAt+181000)
  const map=snapshot().set(LOGS,JSON.stringify([newer,d,c,s]))
  .set(sourceKey(d.recipeId!),JSON.stringify([s.id,s.createdAt]))
  .set(sourceKey(newer.recipeId!),JSON.stringify([s.id,s.createdAt,'repeat']))
  const observation=(row:BrewLog)=>JSON.stringify({version:1,source:'user_reported',recordedAtMs:row.createdAt,
    cup:outcomeAnchor(row),context:{method:'v60',recipeId:row.recipeId,durationS:row.durationS,durationSource:row.provenance?.fields?.durationS??null},answers:report})
  map.set(brewObservationKey(s)!,observation(s)).set(brewObservationKey(d)!,observation(d))
  const pair={source:outcomeAnchor(s),child:outcomeAnchor(d),axis:'doseG' as const,goal:'too-strong' as const}
  const fresh=freshStrengthOutcome(pair,answers,map)
  if(!fresh)throw Error('valid dose fixture required')
  const outcome=await planStrengthOutcomeSave({pair,answers,confirmation:fresh.confirmation,confirmed:true,result:'better',recordedAt:d.createdAt+1,expectedRaw:null},map,crypto.subtle)
  if(outcome.kind!=='write')throw Error('valid strength outcome required')
  map.set(outcome.key,JSON.stringify({version:1,lifecycle:'active',recordRaw:outcome.raw}))
  const bitterKey=await record(map,'worse')
  const strength=prepareTemperatureMemory(newer,'too-strong',report,map)
  const bitter=prepareTemperatureMemory(newer,'bitter',report,map)
  if(strength.kind!=='candidate'||bitter.kind!=='candidate')throw Error('expected two independent goals')
  expect(strength.record).toMatchObject({version:3,result:'better',pair:{goal:'too-strong',axis:'doseG'}})
  expect(bitter.record).toMatchObject({version:1,result:'worse'})
  expect(await verifyTemperatureMemory(strength,crypto.subtle)).toBe(true)
  expect(await verifyTemperatureMemory(bitter,crypto.subtle)).toBe(true)
  expect(temperatureMemoryStillCurrent(strength,newer,'too-strong',report,map)).toBe(true)
  expect(temperatureMemoryStillCurrent(strength,newer,'bitter',report,map)).toBe(false)
  const changed=new Map(map),newContext=edit(changed,newer.id,{waterSnapshot:{...water,gh:80}})
  expect(prepareTemperatureMemory(newContext,'too-strong',report,changed).kind).toBe('none')
  expect(temperatureMemoryStillCurrent(strength,newContext,'too-strong',report,changed)).toBe(false)
  const changedUnknown=new Map(map),unknown=edit(changedUnknown,newer.id,{waterSnapshot:undefined})
  expect(prepareTemperatureMemory(unknown,'too-strong',report,changedUnknown).kind).toBe('blocked')
  const outer=JSON.parse(map.get(bitterKey)!),inner=JSON.parse(outer.recordRaw)
  inner.witness.digest='0'.repeat(64);outer.recordRaw=JSON.stringify(inner)
  const corrupt=new Map(map).set(bitterKey,JSON.stringify(outer)),invalid=prepareTemperatureMemory(newer,'too-strong',report,corrupt)
  if(invalid.kind!=='candidate')throw Error('unverified candidate expected')
  expect(await verifyTemperatureMemory(invalid,crypto.subtle)).toBe(false)
  expect(temperatureMemoryStillCurrent(invalid,newer,'too-strong',report,corrupt)).toBe(false)
})

it('recognized separate Moccamaster V4 never affects a V60 memory; malformed V4 remains blocked',async()=>{
 const {freshMoccaOutcome,planMoccaOutcomeSave}=await import('./moccamasterStrengthOutcome')
 const m=(id:string,doseG:number,createdAt:number)=>{
   const row:BrewLog={...cup(id,93,createdAt),title:'Moccamaster',method:'moccamaster',doseG,waterG:500,steps:[{duration:300,pourTo:500}],startedAt:createdAt-300000,durationS:300}
   return {...row,provenance:createBrewLogProvenance(row,createdAt)}
 }
 const ms=m('ms',30,s.createdAt-700000),mc=m('mc',28.5,ms.createdAt+301000)
 const map=snapshot();map.set(LOGS,JSON.stringify([n,c,s,mc,ms]));map.set(sourceKey(mc.recipeId!),JSON.stringify([ms.id,ms.createdAt]))
 await record(map)
 const previous=candidate(map)
 const pair={source:outcomeAnchor(ms),child:outcomeAnchor(mc),method:'moccamaster' as const,axis:'doseG' as const,goal:'too-strong' as const}
 const attestation={sourceGoalConfirmed:true,samePreparationConfirmed:true} as const,fresh=freshMoccaOutcome(pair,attestation,map)
 if(!fresh)throw Error('machine fixture')
 const plan=await planMoccaOutcomeSave({pair,attestation,confirmed:true,result:'better',confirmation:fresh.confirmation,expectedRaw:null,recordedAt:mc.createdAt+1},map,crypto.subtle)
 if(plan.kind!=='write')throw Error('machine plan')
 for(const lifecycle of ['active','dormant','archived']){
   map.set(plan.key,JSON.stringify({version:1,lifecycle,recordRaw:plan.raw}))
   const current=candidate(map)
   expect(current.record).toEqual(previous.record);expect(current.otherGoalProofs).toEqual(previous.otherGoalProofs)
   expect(await verifyTemperatureMemory(current,crypto.subtle)).toBe(true)
 }
 map.set(plan.key,'{"future":true}')
 expect(prepareTemperatureMemory(n,'bitter',report,map).kind).toBe('blocked')
})

it('current memory must reject a known dose mismatch in each historical or current cup without changing old evidence',async()=>{
  const map=snapshot();const key=await record(map)
  const value=candidate(map);expect(await verifyTemperatureMemory(value,crypto.subtle)).toBe(true)
  const measurement=(cup:BrewLog,grams:number)=>JSON.stringify([{id:'measurement-'+cup.id,logId:cup.id,version:1,cupAnchor:{createdAt:cup.createdAt,startedAt:cup.startedAt},measurement:{version:1,readings:[{source:'manual',instrument:'other-refractometer',tdsPercent:1.3,recordedAtMs:cup.createdAt+1}],selectedReadingIndex:0,actualDryDose:{grams,source:'user_reported',recordedAtMs:cup.createdAt+1}}}])
  for(const cup of [s,c,n]){
    const changed=new Map(map).set('brewmate.extraction-records.v1',measurement(cup,cup.doseG-1))
    expect(prepareTemperatureMemory(n,'bitter',report,changed).kind).toBe('blocked')
    expect(temperatureMemoryStillCurrent(value,n,'bitter',report,changed)).toBe(false)
    expect(changed.get(key)).toBe(map.get(key))
    expect(prepareTemperatureMemory(n,'bitter',report,new Map(map).set('brewmate.extraction-records.v1',measurement(cup,cup.doseG))).kind).toBe('candidate')
  }
  expect(prepareTemperatureMemory(n,'bitter',report,new Map(map).set('brewmate.extraction-records.v1','{invalid')).kind).toBe('blocked')
})
