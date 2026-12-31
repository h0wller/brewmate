import {describe,expect,it} from 'vitest'
import {methodSteps} from './beans/engine'
import {moccamasterModeForPlan,resizeMoccamasterWater} from './moccamasterPlan'

describe('exact tank geometry on independent Moccamaster water edit',()=>{
 for(const mode of ['standard','manual-prewet'] as const)it(mode,()=>{
  const source=methodSteps('moccamaster',55,919,{bloom:35,moccamasterMode:mode})
  const before=JSON.stringify(source)
  for(const water of [750,1000,1250]){
   const resized=resizeMoccamasterWater(source,919,water)!
   expect(resized).toEqual(methodSteps('moccamaster',55,water,{bloom:35,moccamasterMode:mode}))
   expect(moccamasterModeForPlan(resized,water)).toBe(mode)
  }
  expect(JSON.stringify(source)).toBe(before)
  for(const water of [0,-1,NaN,Infinity])expect(resizeMoccamasterWater(source,919,water)).toBeUndefined()
  expect(resizeMoccamasterWater(source,1000,1100)).toBeUndefined()
  expect(resizeMoccamasterWater([{duration:300,pourTo:919}],919,1000)).toBeUndefined()
  if(mode==='manual-prewet')for(const water of [100,138])expect(resizeMoccamasterWater(source,919,water)).toBeUndefined()
 })
})
