import {describe,expect,it} from 'vitest'
import type {BrewLog} from '../types'
import type {ExtractionRecord} from '../extraction/records'
import {doseChoiceStillCurrent,repeatDoseContext,planDosesComparable} from './repeatDose'

const log:BrewLog={id:'cup',title:'V60',method:'v60',doseG:15,waterG:250,tempC:93,steps:[{duration:180,pourTo:250}],startedAt:1,createdAt:180001,durationS:180}
const anchor={createdAt:log.createdAt,startedAt:log.startedAt}
const record=(id:string,dose?:number):ExtractionRecord=>({version:1,id,logId:log.id,cupAnchor:anchor,measurement:{version:1,readings:[{source:'manual',instrument:'other-refractometer',tdsPercent:1.3,recordedAtMs:2}],selectedReadingIndex:0,...(dose===undefined?{}:{actualDryDose:{grams:dose,source:'user_reported',recordedAtMs:2}})}})
const snapshot=(records:ExtractionRecord[],staged=new Map<string,typeof anchor|null>())=>({records,staged})
describe('repeat using recorded actual dry dose',()=>{
  it('only uses attached saved valid mass, not plan, beverage mass or staged observations',()=>{
    const r=record('other',14)
    expect(repeatDoseContext(log,snapshot([record('equal',15),record('unknown'),{...r,cupAnchor:undefined}]))).toEqual({kind:'none'})
    expect(repeatDoseContext(log,snapshot([r],new Map([[r.id,anchor]])))).toEqual({kind:'none'})
    expect(repeatDoseContext(log,snapshot([{...r,cupAnchor:{...anchor,createdAt:2}},{...r,id:'bad',measurement:{version:99}}]))).toEqual({kind:'none'})
  })
  it('allows an explicit unique different dose or the original plan but forbids implicit use',()=>{
    const context=repeatDoseContext(log,snapshot([record('a',14),record('b',14),record('missing')]))
    expect(context).toMatchObject({kind:'different',actual:14})
    if(context.kind!=='different')return
    const choice={planned:15,chosen:14,witness:context.witness}
    expect(doseChoiceStillCurrent(log,context)).toBe(false)
    expect(doseChoiceStillCurrent(log,context,choice)).toBe(true)
    expect(doseChoiceStillCurrent(log,context,{...choice,chosen:15})).toBe(true)
    expect(doseChoiceStillCurrent(log,context,{...choice,chosen:13})).toBe(false)
    const updated=repeatDoseContext(log,snapshot([record('a',14),record('b',13)]))
    expect(doseChoiceStillCurrent(log,updated,choice)).toBe(false)
    expect(doseChoiceStillCurrent(log,{kind:'none'},choice)).toBe(false)
  })
  it('does not choose among conflicting recorded doses',()=>{
    const context=repeatDoseContext(log,snapshot([record('a',14),record('b',15)]))
    expect(context).toMatchObject({kind:'conflict',doses:[14,15]})
    if(context.kind!=='conflict')return
    const choice={planned:15,chosen:14,witness:context.witness}
    expect(doseChoiceStillCurrent(log,context,choice)).toBe(false)
    expect(doseChoiceStillCurrent(log,context,{...choice,chosen:15})).toBe(true)
  })
})

it('rejects a known mismatch or conflict in any cup of a plan-based comparison',()=>{
  const child={...log,id:'child',doseG:14.3},current={...log,id:'current'}
  const attached=(cup:BrewLog,grams:number,id='dose-'+cup.id)=>({...record(id,grams),logId:cup.id})
  const exact=[attached(log,15),attached(child,14.3),attached(current,15)]
  expect(planDosesComparable(snapshot([]),log,child,current)).toBe(true)
  expect(planDosesComparable(snapshot(exact),log,child,current)).toBe(true)
  for(const cup of [log,child,current]){
    const mismatch=attached(cup,cup.doseG-1,'mismatch')
    expect(planDosesComparable(snapshot([mismatch]),log,child,current)).toBe(false)
    expect(planDosesComparable(snapshot([...exact,mismatch]),log,child,current)).toBe(false)
    expect(planDosesComparable(snapshot([...exact,mismatch],new Map([[mismatch.id,anchor]])),log,child,current)).toBe(true)
  }
  expect(planDosesComparable(snapshot([{...attached(log,13),logId:'unrelated'},{...attached(child,13),cupAnchor:{...anchor,startedAt:99}}]),log,child,current)).toBe(true)
})
