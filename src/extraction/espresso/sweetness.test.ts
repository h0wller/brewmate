import {expect,it} from 'vitest'
import {reviewEspresso} from './review'
import {sweetnessCheck,sweetnessPair} from './sweetness'
import type {EspressoShotV1} from './shotJournal'

const context={version:1 as const,lot:{id:'one',name:'Lot',createdAt:1,roastDate:'2025-01-12'},
  water:{id:'w',name:'W',gh:50},machine:'M',basket:'B',temperatureC:92,pressureBar:9,
  grind:{grinder:{id:'eureka-drogheria',profileId:'01234567-1234-4321-8123-456789abcdef'},setting:'5.1'}}
const a:EspressoShotV1={id:'a',recordedAt:10,source:'user_reported',doseG:18,beverageG:36,seconds:28,tdsPercent:9,context}
const b={...a,id:'b',recordedAt:20,seconds:null,tdsPercent:null}

it('asks about both tastes without inferring either from extraction',()=>{
  const facts={dose:'18',beverage:'36',tds:'9',seconds:'28',conditions:false,strength:'unknown' as const,now:30}
  const review=reviewEspresso({...facts,goal:'sweetness'})
  expect(review.kind).toBe('control')
  expect(review.message).toMatch(/слаще.*горечь/)
  expect(review.message).not.toMatch(/\d/)
  expect(reviewEspresso({...facts,goal:'unknown'}).kind).toBe('goal')
  expect(reviewEspresso({...facts,goal:'sweetness',dose:''}).kind).toBe('measure')
})
it('only compares distinct standalone repeats with complete matching conditions',()=>{
  expect(sweetnessPair(a,b)).toBe('ready')
  for(const change of [{doseG:17},{beverageG:37},{recordedAt:10},{id:'a'},{context:undefined},
    {trialOf:{contract:'espresso-output-v1' as const,shotId:'a',recordedAt:10,expectedOutputG:37.8}}])
    expect(sweetnessPair(a,{...b,...change})).not.toBe('ready')
  for(const delta of [{lot:{...context.lot,id:'two'}},{water:{...context.water,gh:55}},
    {grind:{...context.grind,setting:'5.2'}},{machine:'N'},{basket:'C'},{temperatureC:90},{pressureBar:8}])
    expect(sweetnessPair(a,{...b,context:{...context,...delta}})).toBe('different')
  const incomplete={...context,grind:undefined}
  expect(sweetnessPair({...a,context:incomplete},{...b,context:incomplete})).toBe('missing')
})
it('requires both observations and protects the liked reduction in bitterness',()=>{
  for(const sweet of ['more','same','less','unknown',''])
    for(const bitter of ['more','same','less','unknown','']){
      const message=sweetnessCheck(sweet,bitter)
      expect(message.includes('слаще без усиления горечи')).toBe(sweet==='more'&&['same','less'].includes(bitter))
    }
})
