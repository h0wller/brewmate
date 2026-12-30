import { expect, it } from 'vitest'
import type { BrewLog } from '../types'
import { stableJson } from '../sync/merge'
import { createBrewLogProvenance } from './provenance'
import { repeatPlanFromLog } from './repeatPlan'
import { sourceKey } from './cupDecision'
import { brewObservationKey } from './brewObservation'
import { outcomeDigest, parseGoalTemperatureOutcome, planOutcomeSave } from './temperatureOutcome'
import { freshStrengthOutcome, strengthOutcomeKey, parseStrengthOutcome, planStrengthOutcomeSave, verifyStrengthOutcome,
  guardStrengthOutcomeWrite, type StrengthPair } from './strengthOutcome'

const grinder={id:'timemore-c3-esp',label:'Своя',profileId:'11111111-1111-4111-8111-111111111111'}
const water={name:'Своя',gh:60,alkalinity:30,tds:100}
function cup(id:string,doseG:number,createdAt:number):BrewLog{
  const row:BrewLog={id,recipeId:'recipe-'+id,title:'V60',method:'v60',beanId:'bean',beanRoastDate:'2026-10-10',
    doseG,waterG:250,tempC:93,grind:{grinder,setting:'24 клика',size:'medium'},waterSnapshot:water,waterPlan:water,
    steps:[{duration:45,pourTo:45},{duration:45,pourTo:150},{duration:90,pourTo:250}],
    createdAt,updatedAt:createdAt,startedAt:createdAt-180000,durationS:180}
  return {...row,provenance:createBrewLogProvenance(row,createdAt)}
}
const s=cup('s',15,1700000000000),c=cup('c',14.3,s.createdAt+181000)
const anchor=(v:BrewLog)=>({logId:v.id,createdAt:v.createdAt,startedAt:v.startedAt})
const pair:StrengthPair={source:anchor(s),child:anchor(c),axis:'doseG',goal:'too-strong'}
const tuple=(v:BrewLog)=>[v.id,v.createdAt,v.startedAt]
const answers={flow:'normal' as const,finish:'with-timer' as const,pourCount:3,pouringDurationS:180}
const link=JSON.stringify([s.id,s.createdAt])
const key='brewmate.temperature-outcome.v3.'+JSON.stringify([tuple(s),tuple(c),'doseG','too-strong'])
const LOGS='brewmate.logs.v1',DELETED='brewmate.deleted.v1',GRINDER='brewmate.grinder.v1'
const observation=(row:BrewLog)=>JSON.stringify({version:1,source:'user_reported',recordedAtMs:row.createdAt,
  cup:anchor(row),context:{method:'v60',recipeId:row.recipeId,durationS:row.durationS,durationSource:row.provenance?.fields?.durationS??null},answers})
const snapshot=()=>new Map([[LOGS,JSON.stringify([c,s])],[DELETED,'{}'],[GRINDER,JSON.stringify({grinder,calibration:{}})],
  [sourceKey(c.recipeId!),link],[brewObservationKey(s)!,observation(s)],[brewObservationKey(c)!,observation(c)]])
const crypto=globalThis.crypto.subtle
function request(map=snapshot()){
  const fresh=freshStrengthOutcome(pair,answers,map)
  if(!fresh)throw Error('missing eligible pair')
  return {pair,answers,confirmed:true,confirmation:fresh.confirmation,result:'better' as const,recordedAt:c.createdAt+1,expectedRaw:null}
}
it('exact reviewed V3 fixture wire and legacy V1/V2 remain distinct; old fixture alone is not actual evidence',async()=>{
  const canonical=JSON.stringify(['brewmate.dose-strength-outcome-witness',3,key,stableJson(s),stableJson(c),
    stableJson(repeatPlanFromLog(s)),stableJson(repeatPlanFromLog(c)),link,null,null,null,null,
    [answers.flow,answers.finish,answers.pourCount,answers.pouringDurationS]])
  const raw=JSON.stringify({version:3,source:'user_reported',pair,confirmed:true,result:'unknown',recordedAt:c.createdAt+1,answers,
    witness:{algorithm:'SHA-256',schema:3,digest:await outcomeDigest(canonical,crypto)}})
  expect(strengthOutcomeKey(pair)).toBe(key)
  expect(parseStrengthOutcome(raw,key)).toEqual(JSON.parse(raw))
  expect(parseGoalTemperatureOutcome(raw)).toBeNull()
  const missing=snapshot();missing.delete(brewObservationKey(s)!);missing.delete(brewObservationKey(c)!)
  expect(freshStrengthOutcome(pair,answers,missing)).toBeUndefined()
  expect(await verifyStrengthOutcome(raw,key,missing,crypto)).toBe(false)
  for(const goal of ['bitter','astringent'] as const){
    const legacy={pair:{source:anchor(s),child:anchor(c),goal},sourceRow:JSON.stringify(s),childRow:JSON.stringify(c),
      sourcePlan:JSON.stringify(repeatPlanFromLog(s)),childPlan:JSON.stringify(repeatPlanFromLog(c)),link,answers,
      sourceDecision:null,childDecision:null,sourceObservation:null,childObservation:null}
    const saved=await planOutcomeSave({basis:legacy,result:'better',confirmed:true,recordedAt:c.createdAt+1,expectedRaw:null},crypto)
    expect(saved.kind).toBe('write')
    if(saved.kind!=='write')throw Error('old wire')
    expect(parseGoalTemperatureOutcome(saved.raw)?.pair.goal).toBe(goal)
    expect(parseStrengthOutcome(saved.raw,saved.key)).toBeNull()
  }
})
it.each(['better','worse','same','unknown'] as const)('pure explicit %s plan, exact hash, no writes, idempotency',async result=>{
  const map=snapshot(),before=new Map(map),req={...request(map),result}
  const fresh=freshStrengthOutcome(pair,answers,map)!
  const canonical=JSON.stringify(['brewmate.dose-strength-outcome-witness',3,key,stableJson(s),stableJson(c),
    stableJson(repeatPlanFromLog(s)),stableJson(repeatPlanFromLog(c)),link,null,null,observation(s),observation(c),
    [answers.flow,answers.finish,answers.pourCount,answers.pouringDurationS]])
  expect(fresh.canonical).toBe(canonical)
  const plan=await planStrengthOutcomeSave(req,map,crypto)
  expect(plan.kind).toBe('write')
  if(plan.kind!=='write')throw Error('write')
  expect(parseStrengthOutcome(plan.raw,key)?.witness.digest).toBe(await outcomeDigest(canonical,crypto))
  expect(await verifyStrengthOutcome(plan.raw,key,map,crypto)).toBe(true)
  expect(guardStrengthOutcomeWrite(plan,map,null)).toBe(true)
  const existing=new Map(map).set(key,plan.raw)
  expect(await planStrengthOutcomeSave({...req,expectedRaw:plan.raw,recordedAt:c.createdAt+2},existing,crypto)).toMatchObject({kind:'unchanged',raw:plan.raw})
  expect(await planStrengthOutcomeSave({...req,expectedRaw:plan.raw,result:result==='better'?'worse':'better'},existing,crypto)).toEqual({kind:'reject'})
  expect(await planStrengthOutcomeSave({...req,result:'skip',confirmed:false},map,crypto)).toEqual({kind:'skip'})
  expect(await planStrengthOutcomeSave({...req,confirmed:false},map,crypto)).toEqual({kind:'reject'})
  expect(await planStrengthOutcomeSave(req,existing,crypto)).toEqual({kind:'reject'})
  expect(map).toEqual(before)
})
it('strict shape, key, closed axes/goals, timestamps, answers, and digest; stale stored bytes remain inert',async()=>{
  const map=snapshot(),req=request(map),plan=await planStrengthOutcomeSave(req,map,crypto)
  if(plan.kind!=='write')throw Error('write')
  const good=JSON.parse(plan.raw)
  const bad=[{...good,extra:true},{...good,version:2},{...good,source:'measured'},{...good,confirmed:false},{...good,result:'skip'},
    {...good,pair:{...pair,axis:'tempC'}},{...good,pair:{...pair,goal:'bitter'}},{...good,pair:{...pair,child:pair.source}},
    {...good,pair:{...pair,source:pair.child,child:pair.source}},{...good,recordedAt:c.createdAt-1},
    {...good,answers:{...answers,flow:'fast'}},{...good,answers:{...answers,pourCount:0}},
    {...good,witness:{...good.witness,schema:2}},{...good,witness:{...good.witness,digest:'not a digest'}}]
  for(const value of bad)expect(parseStrengthOutcome(JSON.stringify(value),key)).toBeNull()
  expect(parseStrengthOutcome(plan.raw,key+' ')).toBeNull()
  expect(parseStrengthOutcome(plan.raw.replace('"version":3','"version":3,"version":3'),key)).toBeNull()
  const stolen=JSON.stringify({...good,witness:{...good.witness,digest:'f'.repeat(64)}})
  expect(await verifyStrengthOutcome(stolen,key,map,crypto)).toBe(false)
  const alteredSource={...s,notes:'later note'}
  const changes=[new Map(map).set(LOGS,JSON.stringify([c,alteredSource])),new Map(map).set(LOGS,JSON.stringify([s,c,c])),
    new Map(map).set(LOGS,JSON.stringify([s,{...c,waterSnapshot:{...water,gh:80}}])),
    new Map(map).set(LOGS,JSON.stringify([s,{...c,grind:{...c.grind!,setting:'27 клика'}}])),
    new Map(map).set(DELETED,JSON.stringify({[s.id]:s.createdAt})),new Map(map).set(sourceKey(c.recipeId!),'[]'),
    new Map(map).set(brewObservationKey(s)!,observation(s).replace('"normal"','"slow"'))]
  for(const changed of changes){
    changed.set(key,plan.raw)
    expect(await verifyStrengthOutcome(plan.raw,key,changed,crypto)).toBe(false)
    expect(await planStrengthOutcomeSave({...req,expectedRaw:plan.raw},changed,crypto)).toEqual({kind:'reject'})
    expect(guardStrengthOutcomeWrite(plan,changed,plan.raw)).toBe(false)
    expect(changed.get(key)).toBe(plan.raw)
  }
})
