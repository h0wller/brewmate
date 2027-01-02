import { expect, it } from 'vitest'
import type { BrewLog } from '../types'
import { sourceKey } from './cupDecision'
import { createBrewLogProvenance } from './provenance'
import { moccamasterStrengthReview, moccamasterSweetnessDoseReview } from './moccamasterStrengthReview'

const grinder={id:'timemore-c3-esp',label:'Моя кофемолка',profileId:'01234567-1234-4321-8123-456789abcdef'}
const water={name:'Профиль A',gh:60,alkalinity:30,tds:100}
function cup(id:string,doseG:number,createdAt:number,patch:Partial<BrewLog>={}):BrewLog {
  const row:BrewLog={id,recipeId:'recipe-'+id,title:'Moccamaster',method:'moccamaster',doseG,waterG:500,tempC:93,
    steps:[{duration:300,pourTo:500}],grind:{size:'medium',grinder,setting:'24 клика'},beanId:'lot',beanRoastDate:'2026-10-10',
    waterPlan:water,createdAt,startedAt:createdAt-300_000,durationS:300,...patch}
  return {...row,provenance:createBrewLogProvenance(row,row.createdAt)}
}
const a=cup('a',30,1_000_000), b=cup('b',28.5,1_301_000)
function read(link:string|null=JSON.stringify([a.id,a.createdAt]),active=grinder) {
  return {read:(key:string)=>key===sourceKey(b.recipeId!)?link:null,grinder:()=>active}
}
it('recognizes only an exact planned dose pair, without inventing actual water or prior goal',()=>{
  const io=read()
  const review=moccamasterStrengthReview(b,[a,b],io)
  expect(review).toMatchObject({kind:'confirm',source:a})
  expect(a.waterSnapshot).toBeUndefined()
  expect(b.waterSnapshot).toBeUndefined()
  expect(moccamasterStrengthReview(b,[a,b],read(null))).toBeUndefined()
  expect(moccamasterStrengthReview(b,[a,b],read(JSON.stringify([a.id,a.createdAt,'repeat'])))).toEqual({kind:'unavailable'})
  const repeat=cup('b',30,b.createdAt)
  expect(moccamasterStrengthReview(repeat,[a,repeat],read(JSON.stringify([a.id,a.createdAt,'repeat'])))).toBeUndefined()
  expect(moccamasterStrengthReview(cup('b',31,1_301_000),[a,cup('b',31,1_301_000)],io)).toBeUndefined()
})
it('fails closed for missing, ambiguous or opaque linked anchors',()=>{
  const io=read()
  expect(moccamasterStrengthReview(b,[b],io)).toEqual({kind:'unavailable'})
  expect(moccamasterStrengthReview(b,[a,a,b],io)).toEqual({kind:'unavailable'})
  expect(moccamasterStrengthReview(b,[a,b,b],io)).toEqual({kind:'unavailable'})
  expect(moccamasterStrengthReview(b,[a,b],read('opaque'))).toEqual({kind:'unavailable'})
  expect(moccamasterStrengthReview(b,[a,{...b,doseG:28}],io)).toEqual({kind:'unavailable'})
  expect(moccamasterStrengthReview(b,[{...a,updatedAt:a.createdAt+1},b],io)).toEqual({kind:'unavailable'})
  expect(moccamasterStrengthReview(b,[{...a,provenance:undefined},b],io)).toEqual({kind:'unavailable'})
  expect(moccamasterStrengthReview(b,[a,b],{...io,read:()=>{throw Error()}})).toEqual({kind:'unavailable'})
})
it('does not compare on changed plan/context, unknown profile, edited or delayed cup',()=>{
  const io=read()
  for(const changed of [
    {waterPlan:{...water,gh:90}}, {waterPlan:undefined}, {waterSnapshot:water},
    {grind:{...b.grind!,setting:'25 кликов'}}, {beanId:'other'}, {tempC:94}, {tempC:0}, {waterG:600},
    {steps:[{duration:310,pourTo:500}]}, {durationS:780,startedAt:b.createdAt-780_000},
  ] as Partial<BrewLog>[]){
    const c=cup('b',28.5,b.createdAt,changed)
    expect(moccamasterStrengthReview(c,[a,c],io),JSON.stringify(changed)).toEqual({kind:'unavailable'})
  }
  expect(moccamasterStrengthReview(b,[a,b],read(undefined,{...grinder,label:'Другая'}))).toEqual({kind:'unavailable'})
})

// The old unknown/unknown pair remains transient. Only complete, explicitly
// selected and equal water records qualify when either cup recorded water.
it('checks recorded actual-water evidence without promoting a partial profile',()=>{
  const source=cup('a',30,a.createdAt,{waterSnapshot:water})
  const child=cup('b',28.5,b.createdAt,{waterSnapshot:water})
  expect(moccamasterStrengthReview(child,[source,child],read())).toMatchObject({kind:'confirm',actualWaterRecorded:true})
  for(const snapshot of [{...water,gh:70},{name:'TDS only',tds:20}]){
    const changed=cup('b',28.5,b.createdAt,{waterSnapshot:snapshot})
    expect(moccamasterStrengthReview(changed,[source,changed],read())).toEqual({kind:'unavailable'})
  }
  const partialA=cup('a',30,a.createdAt,{waterSnapshot:{name:'TDS only',tds:20}})
  const partialB=cup('b',28.5,b.createdAt,{waterSnapshot:{name:'TDS only',tds:20}})
  expect(moccamasterStrengthReview(partialB,[partialA,partialB],read())).toEqual({kind:'unavailable'})
  expect(moccamasterStrengthReview(child,[a,child],read())).toEqual({kind:'unavailable'})
})

it('sweetness manual dose-only pair requires exact actual water, literal dial and explicit confirmation',()=>{
  const source=cup('a',30,a.createdAt,{waterSnapshot:water}),child=cup('b',31,b.createdAt,{waterSnapshot:water})
  const io={...read(),taste:()=>JSON.stringify({improve:'low-sweetness'})}
  const result=moccamasterSweetnessDoseReview(child,[source,child],io)
  expect(result).toMatchObject({kind:'confirm',source,actualWaterRecorded:true})
  expect(moccamasterSweetnessDoseReview(child,[source,child],read())).toMatchObject({kind:'confirm'}) // unknown prior goal is asked, not established
  expect(moccamasterSweetnessDoseReview(child,[source,child],{...io,taste:()=>JSON.stringify({improve:'too-strong'})})).toBeUndefined()
  expect(moccamasterSweetnessDoseReview(child,[source,child],{...io,taste:()=>'{broken'})).toEqual({kind:'unavailable'})
  for(const delta of [{waterSnapshot:undefined},{waterSnapshot:{...water,gh:80}},{waterG:600},{beanId:'different'},{tempC:94}, {grind:{...child.grind!,setting:'примерно 24 клика'}}] as Partial<BrewLog>[]){
    const changed=cup('b',31,b.createdAt,{waterSnapshot:water,...delta})
    expect(moccamasterSweetnessDoseReview(changed,[source,changed],io),JSON.stringify(delta)).toEqual({kind:'unavailable'})
  }
  expect(moccamasterSweetnessDoseReview(cup('b',31,b.createdAt),[a,cup('b',31,b.createdAt)],io)).toBeUndefined()
  const aAuto=cup('a',30,a.createdAt,{tempC:0,waterSnapshot:water}),bAuto=cup('b',31,b.createdAt,{tempC:0,waterSnapshot:water})
  expect(moccamasterSweetnessDoseReview(bAuto,[aAuto,bAuto],io)).toMatchObject({kind:'confirm'}) // machine settings attestation, not a temperature measurement
  expect(moccamasterStrengthReview(child,[source,child],io)).toBeUndefined() // does not change strength contract
})
