import { describe, expect, it } from 'vitest'
import { canonicalOutcomeWitness, outcomeDigest, outcomeKey, parseTemperatureOutcome, planOutcomeSave,
  guardOutcomeWrite, confirmOutcomeWrite, outcomeHistoryStatus, type OutcomeBasis, type TemperatureOutcome } from './temperatureOutcome'

const source={logId:'a · кофе',createdAt:100,startedAt:10}
const child={logId:'b',createdAt:300,startedAt:200}
const pair={source,child,goal:'bitter' as const}
const answers={flow:'normal' as const,finish:null,pourCount:null,pouringDurationS:null}
const row=(anchor: typeof source, tempC:number)=>JSON.stringify({id:anchor.logId,createdAt:anchor.createdAt,startedAt:anchor.startedAt,method:'v60',tempC,notes:'НЕ ПЕРЕНОСИТЬ'})
const basis:OutcomeBasis={pair,sourceRow:row(source,93),childRow:row(child,92),sourcePlan:'{"tempC":93}',childPlan:'{"tempC":92}',
  link:JSON.stringify([source.logId,source.createdAt]),sourceDecision:null,childDecision:'Доработать',
  sourceObservation:null,childObservation:null,answers}
const crypto=globalThis.crypto.subtle
const canonical=()=>canonicalOutcomeWitness(basis)!
async function prepared(result:'better'|'worse'|'same'|'unknown'='better', expectedRaw:string|null=null) {
  return planOutcomeSave({basis,result,confirmed:true,recordedAt:301,expectedRaw},crypto)
}
describe('bounded temperature outcome kernel (not storage)',()=>{
  it('uses ordered anchored keys, exact goal, strict timestamps and identities',()=>{
    expect(outcomeKey(pair)).toContain('bitter')
    expect(outcomeKey({...pair,source:child,child:source})).toBeUndefined()
    expect(outcomeKey({...pair,child:{...child,logId:source.logId}})).toBeUndefined()
    expect(outcomeKey({...pair,source:{...source,startedAt:-0}})).toBeUndefined()
    expect(outcomeKey({...pair,goal:'sweet' as 'bitter'})).toBeUndefined()
  })
  it('canonicalizes only retained JSON row/plan objects, raw sidecars remain exact',async()=>{
    const equivalent={...basis,sourceRow:JSON.stringify({notes:'НЕ ПЕРЕНОСИТЬ',method:'v60',tempC:93,startedAt:10,createdAt:100,id:source.logId})}
    expect(canonicalOutcomeWitness(equivalent)).toBe(canonical())
    expect(await outcomeDigest(canonical(),crypto)).toBe('716f2b7ff95ff43d163582c0b057dbecf3f859c785915af1c17d09645b200a8a')
    expect(canonicalOutcomeWitness({...basis,sourceDecision:'__brewmate_cleared__'})).not.toBe(canonical())
    expect(canonicalOutcomeWitness({...basis,sourceRow:basis.sourceRow.replace('НЕ ПЕРЕНОСИТЬ','новая заметка')})).not.toBe(canonical())
  })
  it('rejects duplicate names, malformed or unsupported evidence rather than normalizing it away',()=>{
    for(const invalid of [
      {...basis,sourceRow:'{"id":"a","id":"b"}'},
      {...basis,childRow:basis.sourceRow},
      {...basis,sourcePlan:'{"tempC":93,"tempC":93}'},
      {...basis,link:JSON.stringify([source.logId,source.createdAt,'repeat'])},
      {...basis,sourceDecision:'Не повторять'},
      {...basis,sourceObservation:'null'},
      {...basis,answers:{...answers,flow:'unknown'}},
      {...basis,answers:{...answers,unexpected:true}},
      {...basis,sourceRow:'x'.repeat(1024*1024+1)},
    ]) expect(canonicalOutcomeWitness(invalid as OutcomeBasis)).toBeUndefined()
  })
  it.each(['better','worse','same','unknown'] as const)('record %s is explicit, compact and has no raw notes, plans or sidecars',async(result)=>{
    const plan=await prepared(result)
    expect(plan.kind).toBe('write')
    if(plan.kind!=='write')throw Error('missing plan')
    const record=parseTemperatureOutcome(plan.raw)
    expect(record).toMatchObject({pair,result,confirmed:true,answers,recordedAt:301,witness:{algorithm:'SHA-256',schema:1}})
    expect(plan.raw).not.toContain('НЕ ПЕРЕНОСИТЬ')
    expect(plan.raw).not.toContain('tempC')
    expect(plan.raw.length).toBeLessThan(2048)
    expect(parseTemperatureOutcome(plan.raw.replace('"version":1','"version":2'))).toBeNull()
    expect(parseTemperatureOutcome(plan.raw.replace('"version":1','"version":1,"version":1'))).toBeNull()
    expect(parseTemperatureOutcome(plan.raw.replace('"version":1','"version":1,"extra":true'))).toBeNull()
    expect(parseTemperatureOutcome(plan.raw.replace('"confirmed":true','"confirmed":false'))).toBeNull()
  })
  it('skip and unconfirmed comparison create no record, unknown is a real saved answer',async()=>{
    expect(await planOutcomeSave({basis,result:'skip',confirmed:false,recordedAt:301,expectedRaw:null},crypto)).toEqual({kind:'skip'})
    expect((await planOutcomeSave({basis,result:'better',confirmed:false,recordedAt:301,expectedRaw:null},crypto)).kind).toBe('reject')
    expect((await prepared('unknown')).kind).toBe('write')
  })
  it('CAS checks exact fresh canonical witness and exact prior raw; confirms exact readback',async()=>{
    const plan=await prepared()
    if(plan.kind!=='write')throw Error()
    expect(guardOutcomeWrite(plan,basis,null)).toBe(true)
    expect(guardOutcomeWrite(plan,{...basis,sourceRow:basis.sourceRow.replace('НЕ ПЕРЕНОСИТЬ','новая')},null)).toBe(false)
    expect(guardOutcomeWrite(plan,{...basis,childDecision:null},null)).toBe(false)
    expect(guardOutcomeWrite(plan,basis,'{}')).toBe(false)
    expect(confirmOutcomeWrite(plan,basis,plan.raw)).toBe(true)
    expect(confirmOutcomeWrite(plan,basis,null)).toBe(false)
    expect(confirmOutcomeWrite(plan,{...basis,childRow:basis.sourceRow},plan.raw)).toBe(false)
  })
  it('idempotent retry preserves timestamp; different answer or changed witness cannot overwrite',async()=>{
    const first=await prepared()
    if(first.kind!=='write')throw Error()
    const duplicate=await planOutcomeSave({basis,result:'better',confirmed:true,recordedAt:999,expectedRaw:first.raw},crypto)
    expect(duplicate).toMatchObject({kind:'unchanged',raw:first.raw})
    if(duplicate.kind!=='unchanged')throw Error()
    expect(guardOutcomeWrite(duplicate,basis,first.raw)).toBe(true)
    expect(guardOutcomeWrite(duplicate,{...basis,sourceDecision:'Повторить'},first.raw)).toBe(false)
    expect(guardOutcomeWrite(duplicate,basis,null)).toBe(false)
    expect((await prepared('worse',first.raw)).kind).toBe('reject')
    expect((await prepared('better','{"version":2}')).kind).toBe('reject')
    expect((await planOutcomeSave({basis:{...basis,childDecision:null},result:'better',confirmed:true,recordedAt:999,expectedRaw:first.raw},crypto)).kind).toBe('reject')
  })
  it('history remains visible but stale, missing eligibility, deletion and sticky dormant never reactivate',async()=>{
    const plan=await prepared('unknown')
    if(plan.kind!=='write')throw Error()
    const record=parseTemperatureOutcome(plan.raw) as TemperatureOutcome
    expect(outcomeHistoryStatus(record,pair,record.witness.digest,'active')).toBe('current')
    expect(outcomeHistoryStatus(record,pair,undefined,'active')).toBe('stale')
    expect(outcomeHistoryStatus(record,pair,'0'.repeat(64),'active')).toBe('stale')
    expect(outcomeHistoryStatus(record,pair,record.witness.digest,'dormant')).toBe('dormant')
    expect(outcomeHistoryStatus(record,pair,record.witness.digest,'archived')).toBe('archived')
    expect(outcomeHistoryStatus(record,{...pair,child:{...child,startedAt:199}},record.witness.digest,'active')).toBe('stale')
  })
})
