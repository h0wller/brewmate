import {expect,it,vi} from 'vitest'
import type {BrewLog} from '../types'
import {actualCupWater} from './actualWater'
import {createBrewLogProvenance,sanitizeBrewLogProvenance} from './provenance'
import {sanitizeData} from '../sync/merge'
import {repeatWaterContext} from './repeatWater'
import {compareCups} from './compare'
import {canRepeatStoredPlan} from '../storage'

const planned={name:'Plan',gh:60,alkalinity:30,tds:100}
const actual={name:'Selected',tds:20}
const base:BrewLog={id:'a',recipeId:'r',title:'Moccamaster',method:'moccamaster',doseG:30,waterG:500,tempC:93,steps:[{duration:300,pourTo:500}],waterPlan:planned,startedAt:1,createdAt:300001,durationS:300}
const raw={...base,waterSnapshot:actual}
const selected={...raw,provenance:createBrewLogProvenance(raw,raw.createdAt)}
it('machine actual water is explicit user selection, not a sensor or plan',()=>{
  expect(selected.provenance.fields?.waterSnapshot).toEqual({kind:'user_selected',context:'brew_context',capturedAtMs:selected.createdAt})
  expect(actualCupWater(selected)).toEqual(actual)
  expect(actualCupWater(selected)).not.toHaveProperty('gh');expect(actualCupWater(selected)).not.toHaveProperty('alkalinity')
  expect(actualCupWater(base)).toBeUndefined();expect(actualCupWater(raw)).toBeUndefined()
  expect(sanitizeBrewLogProvenance(selected)).toEqual(selected)
  expect(sanitizeData({logs:[selected]}).logs).toEqual([selected])
})
it('opaque or damaged machine snapshot/provenance is not promoted',()=>{
  for(const waterSnapshot of [{...actual,gh:-1},{...actual,future:{value:1}}] as const){
    const log={...selected,waterSnapshot} as BrewLog
    expect(actualCupWater(log)).toBeUndefined()
  }
  const future={...selected,provenance:{...selected.provenance,fields:{...selected.provenance.fields,waterSnapshot:{...selected.provenance.fields?.waterSnapshot,future:'unknown'}}}} as unknown as BrewLog
  expect(actualCupWater(future)).toBeUndefined();expect(sanitizeBrewLogProvenance(future)).toEqual(future)
  for(const provenance of [undefined,{...selected.provenance,version:2},{...selected.provenance,fields:{...selected.provenance.fields,waterSnapshot:{kind:'estimated',estimatedAtMs:1,method:'unknown',version:'1',inputs:[]}}},{...selected.provenance,fields:{...selected.provenance.fields,waterSnapshot:{kind:'user_selected',context:'brew_context',capturedAtMs:1}}}]){
    expect(actualCupWater({...selected,provenance} as BrewLog)).toBeUndefined()
  }
})
it('repeat distinguishes explicit actual vs plan; legacy actual cannot affect repeat',()=>{
  expect(repeatWaterContext(selected)).toEqual({kind:'different',planned,actual,target:false})
  expect(repeatWaterContext(raw)).toEqual({kind:'planned-only',planned,target:false})
  expect(repeatWaterContext({...selected,waterPlan:undefined})).toEqual({kind:'recorded-only',actual,target:false})
  expect(repeatWaterContext({...selected,waterTrialTarget:actual})).toEqual({kind:'different',planned,actual,target:false})
})
it('machine comparison displays selected record, never claims equivalent chemistry',()=>{
  const b={...selected,id:'b'}
  expect(compareCups(selected,b).water).toEqual({first:actual.name,second:actual.name})
  expect(compareCups(selected,b).context).toContain('совпадение записанных данных не подтверждает одинаковый состав воды')
  expect(compareCups(raw,base).water).toBeUndefined()
  expect(compareCups(selected,raw).water).toEqual({first:actual.name,second:'Не указана'})
})

it('repeat revalidates selection eligibility when other provenance changes',()=>{
  let raw=JSON.stringify([selected])
  vi.stubGlobal('localStorage',{getItem:(key:string)=>key==='brewmate.logs.v1'?raw:null})
  try {
    expect(canRepeatStoredPlan(selected)).toBe(true)
    raw=JSON.stringify([{...selected,provenance:{...selected.provenance,fields:{...selected.provenance.fields,durationS:{kind:'timer',capturedAtMs:-1,clock:'other'}}}}])
    expect(canRepeatStoredPlan(selected)).toBe(false)
  } finally {vi.unstubAllGlobals()}
})
