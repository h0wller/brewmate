import {expect,it} from 'vitest'
import type {BrewLog} from '../types'
import {sourceKey} from './cupDecision'
import {createBrewLogProvenance} from './provenance'
import {switchSweetnessReview} from './switchSweetnessReview'
const grinder={id:'timemore-c3-esp',label:'Своя',profileId:'11111111-1111-4111-8111-111111111111'}
const water={name:'Профиль A',gh:60,alkalinity:30,tds:100}
function cup(id:string,doseG:number,createdAt:number,patch:Partial<BrewLog>={}):BrewLog{
  const row:BrewLog={id,recipeId:'recipe-'+id,title:'Switch',method:'hario-switch',doseG,waterG:383,tempC:93,
    steps:[{duration:120,pourTo:383,valve:'closed'},{duration:60,pourTo:383,valve:'open'}],grind:{size:'medium',grinder,setting:'24 клика'},beanId:'lot',beanRoastDate:'2026-10-10',waterPlan:water,createdAt,startedAt:createdAt-180_000,durationS:180,...patch}
  return {...row,provenance:createBrewLogProvenance(row,row.createdAt)}
}
const a=cup('a',23,1_000_000,{waterSnapshot:water}),b=cup('b',23,1_181_000,{waterSnapshot:water,grind:{size:'medium',grinder,setting:'25 кликов'}})
function read(link:string|null=JSON.stringify([a.id,a.createdAt]),active=grinder){
  return {read:(key:string)=>key===sourceKey(b.recipeId!)?link:null,grinder:()=>active}
}
const io={...read(),taste:()=>null}
it('asks for missing source intent and rejects a known different goal or stale source',()=>{
  const review=switchSweetnessReview(b,[a,b],io)
  expect(review?.kind).toBe('confirm')
  expect(switchSweetnessReview(b,[a,b],{...io,taste:()=>JSON.stringify({improve:'too-strong'})})).toBeUndefined()
  expect(switchSweetnessReview(b,[a,b],{...io,...read(null)})).toBeUndefined()
  expect(switchSweetnessReview(b,[a,b],{...io,grinder:()=>undefined})?.kind).not.toBe('confirm')
  const legacy=structuredClone(a)
  delete legacy.provenance!.fields!.waterSnapshot
  expect(switchSweetnessReview(b,[legacy,b],io)?.kind).not.toBe('confirm')
})
it('requires one actual dial change and identical selected water, lot, valve geometry and ordinary timers',()=>{
  for(const patch of [
    {waterSnapshot:undefined},{waterSnapshot:{...water,gh:80}},{beanId:'other'},{tempC:94},
    {steps:[{duration:110,pourTo:383,valve:'closed'},{duration:70,pourTo:383,valve:'open'}]},
    {durationS:30,startedAt:b.createdAt-30000},
    ...['24','примерно 25','25 мкм','25.5','-1','91 кликов'].map(setting=>({grind:{...b.grind,setting}}))
  ] as Partial<BrewLog>[]){
    const changed=cup('b',23,b.createdAt,{waterSnapshot:water,grind:b.grind,...patch})
    expect(switchSweetnessReview(changed,[a,changed],io)?.kind,JSON.stringify(patch)).not.toBe('confirm')
  }
})
