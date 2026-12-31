import {expect,it} from 'vitest'
import type {BrewLog} from '../types'
import {sourceKey} from './cupDecision'
import {createBrewLogProvenance} from './provenance'
import {moccamasterStrengthReview,switchStrengthReview} from './moccamasterStrengthReview'
const grinder={id:'timemore-c3-esp',label:'Своя',profileId:'11111111-1111-4111-8111-111111111111'}
const water={name:'Профиль A',gh:60,alkalinity:30,tds:100}
function cup(id:string,doseG:number,createdAt:number,patch:Partial<BrewLog>={}):BrewLog{
  const row:BrewLog={id,recipeId:'recipe-'+id,title:'Switch',method:'hario-switch',doseG,waterG:383,tempC:93,
    steps:[{duration:120,pourTo:383,valve:'closed'},{duration:60,pourTo:383,valve:'open'}],grind:{size:'medium',grinder,setting:'24 клика'},beanId:'lot',beanRoastDate:'2026-10-10',waterPlan:water,createdAt,startedAt:createdAt-180_000,durationS:180,...patch}
  return {...row,provenance:createBrewLogProvenance(row,row.createdAt)}
}
const a=cup('a',23,1_000_000),b=cup('b',21.8,1_181_000)
function read(link:string|null=JSON.stringify([a.id,a.createdAt]),active=grinder){
  return {read:(key:string)=>key===sourceKey(b.recipeId!)?link:null,grinder:()=>active}
}
it('recognizes the exact Switch dose-only linked pair, not Moccamaster or an unlinked cup',()=>{
  expect(switchStrengthReview(b,[a,b],read())).toMatchObject({kind:'confirm',source:a,actualWaterRecorded:false})
  expect(moccamasterStrengthReview(b,[a,b],read())).toBeUndefined()
  expect(switchStrengthReview(b,[a,b],read(null))).toBeUndefined()
  expect(switchStrengthReview(b,[a,b],read(JSON.stringify([a.id,a.createdAt,'repeat'])))).toEqual({kind:'unavailable'})
  expect(switchStrengthReview(b,[a,a,b],read())).toEqual({kind:'unavailable'})
})
it('refuses changed water, temperature, grinder, dose-only plan, valve, incomplete or late evidence',()=>{
  for(const patch of [
    {waterPlan:{...water,gh:99}},{waterSnapshot:water},{waterG:400},{tempC:94},{grind:{...b.grind!,setting:'25 клика'}},
    {steps:[{duration:120,pourTo:383,valve:'open'},{duration:60,pourTo:383,valve:'closed'}]},
    {steps:[{duration:120,pourTo:383},{duration:60,pourTo:383,valve:'open'}]},
    {durationS:780,startedAt:b.createdAt-780_000},
  ] as Partial<BrewLog>[]){
    const changed=cup('b',21.8,b.createdAt,patch)
    expect(switchStrengthReview(changed,[a,changed],read()),JSON.stringify(patch)).toEqual({kind:'unavailable'})
  }
  expect(switchStrengthReview(b,[a,b],read(undefined,{...grinder,label:'Другая'}))).toEqual({kind:'unavailable'})
})
it('known selected water does not infer a measurement or accept mismatched actual water',()=>{
  const aa=cup('a',23,a.createdAt,{waterSnapshot:water}),bb=cup('b',21.8,b.createdAt,{waterSnapshot:water})
  expect(switchStrengthReview(bb,[aa,bb],read())).toMatchObject({kind:'confirm',actualWaterRecorded:true})
  const changed=cup('b',21.8,b.createdAt,{waterSnapshot:{...water,gh:90}})
  expect(switchStrengthReview(changed,[aa,changed],read())).toEqual({kind:'unavailable'})
})
it('an early or unknown unlinked timer does not newly enter the linked review guard',()=>{
  const early=cup('b',21.8,b.createdAt,{durationS:30,startedAt:b.createdAt-30_000})
  const unknown={...b,provenance:undefined}
  expect(switchStrengthReview(early,[a,early],read(null))).toBeUndefined()
  expect(switchStrengthReview(unknown,[a,unknown],read(null))).toBeUndefined()
  expect(switchStrengthReview(early,[a,early],read())).toEqual({kind:'unavailable'})
  expect(switchStrengthReview(unknown,[a,unknown],read())).toEqual({kind:'unavailable'})
})
