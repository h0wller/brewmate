import {describe,expect,it} from 'vitest'
import {reviewEspresso} from './review'
import {compareEspressoTrial,type EspressoTrialInput} from './comparison'

const base=reviewEspresso({dose:'15,5',beverage:'33,8',seconds:'25',tds:'9,76',goal:'sharp',conditions:true,strength:'allow',now:1700000000000})
if(base.kind!=='trial')throw Error('fixture must be a numerical trial')
const trial:EspressoTrialInput={dose:'15,5',beverage:'35,5',seconds:'27',tds:'9,2',conditions:true,sharpness:'less',pleasant:'preserved',now:1700000001000}
describe('espresso comparison is a specific actual trial, not a causal diagnosis',()=>{
  it('uses reported second shot and only explicitly observed taste',()=>{
    const r=compareEspressoTrial(base,trial)
    expect(r.kind).toBe('supported')
    expect(r.ey).toBeCloseTo(9.2*35.5/15.5)
    expect(r.actualOutputG).toBe(35.5)
  })
  it('blocks unsupported, changed or absent facts regardless of positive taste',()=>{
    for(const input of [{conditions:false},{dose:'16'},{beverage:'33,8'},{beverage:'36'},{beverage:'31'},{dose:''},{beverage:''}])expect(compareEspressoTrial(base,{...trial,...input}).kind).toBe('not-comparable')
    expect(compareEspressoTrial(base,{...trial,tds:'100'}).kind).toBe('invalid')
  })
  it('preserves actual values when the target differs inside the small trial envelope',()=>{
    expect(compareEspressoTrial(base,{...trial,beverage:'35,4',tds:''})).toMatchObject({kind:'supported',actualOutputG:35.4,ey:null})
    expect(compareEspressoTrial(base,{...trial,beverage:'35,6'}).kind).toBe('not-comparable')
    const tiny=reviewEspresso({dose:'5',beverage:'2,5',seconds:'25',tds:'',goal:'sharp',conditions:true,strength:'allow',now:1})
    if(tiny.kind!=='trial')throw Error('tiny fixture')
    expect(compareEspressoTrial(tiny,{...trial,dose:'5',beverage:'4,5',tds:''}).kind).toBe('not-comparable')
  })
  it('negative and unknown outcomes never authorize another change',()=>{
    for(const sharpness of ['same','more'] as const)expect(compareEspressoTrial(base,{...trial,sharpness}).kind).toBe('not-supported')
    expect(compareEspressoTrial(base,{...trial,pleasant:'lost'}).kind).toBe('not-supported')
    expect(compareEspressoTrial(base,{...trial,sharpness:'unknown'}).kind).toBe('unknown')
    expect(compareEspressoTrial(base,{...trial,pleasant:'unknown'}).kind).toBe('unknown')
  })
})
