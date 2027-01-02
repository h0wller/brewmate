import {describe,expect,it} from 'vitest'
import {espressoMasses,reviewEspresso} from './review'

const sample={dose:'15,5',beverage:'33,8',seconds:'25',tds:'9,76',goal:'sharp' as const,conditions:true,strength:'allow' as const,now:1700000000000}
describe('espresso review: actual measurements, not filter plans',()=>{
  it('calculates ratio and EY from actual masses, offers only a bounded manual output test',()=>{
    const result=reviewEspresso(sample)
    expect(result.kind).toBe('trial')
    expect(result.ratio).toBeCloseTo(33.8/15.5)
    expect(result.ey).toBeCloseTo(9.76*33.8/15.5)
    if(result.kind==='trial')expect(result.targetG).toBe(35.5)
  })
  it('no inferred EY from TDS alone, no trial without confirmed masses or repeatable conditions',()=>{
    expect(reviewEspresso({...sample,beverage:''})).toMatchObject({kind:'measure',ey:null,ratio:null})
    expect(reviewEspresso({...sample,conditions:false})).toMatchObject({kind:'control'})
    expect(reviewEspresso({...sample,strength:'preserve'})).toMatchObject({kind:'control'})
    expect(reviewEspresso({...sample,strength:'unknown'})).toMatchObject({kind:'control'})
  })
  it('offers a bounded manual preparation check when preserving liked strength',()=>{
    const result=reviewEspresso({...sample,dose:'18',beverage:'36',seconds:'28',tds:'9',strength:'preserve'})
    expect(result.kind).toBe('control')
    expect(result).not.toHaveProperty('targetG')
    expect(result.message).toMatch(/только распределение кофе/)
    expect(result.message).toMatch(/дозу, выход, помол/)
    expect(result.message).toMatch(/при похожей температуре/)
    expect(result.message).toMatch(/крепость изменилась/)
    expect(reviewEspresso({...sample,strength:'unknown'}).message).not.toContain('распределение')
    expect(reviewEspresso({...sample,strength:'preserve',conditions:false}).message).not.toContain('распределение')
  })
  it('does not equate pleasant acidity or liked taste with failure',()=>{
    for(const goal of ['pleasant','keep'] as const)expect(reviewEspresso({...sample,goal})).toMatchObject({kind:'keep'})
    expect(reviewEspresso({...sample,goal:'both',conditions:false,strength:'unknown'})).toMatchObject({kind:'control'})
  })
  it('keeps descriptive measurements but withholds an unsupported numeric shot target',()=>{
    for(const input of [{dose:'500',beverage:'1000'},{dose:'0,001',beverage:'33,8'},{dose:'15',beverage:'91'}])
      expect(reviewEspresso({...sample,...input,tds:''}).kind).toBe('control')
  })
  it('rejects invalid numbers and impossible recovered extraction without a numerical trial',()=>{
    for(const v of ['0','-1','1e2','NaN','3,4,5','101'])expect(reviewEspresso({...sample,tds:v}).kind).toBe('invalid')
    expect(reviewEspresso({...sample,tds:'100'}).kind).toBe('invalid')
    expect(reviewEspresso({...sample,tds:''}).ey).toBeNull()
    expect(reviewEspresso({...sample,goal:'unknown'}).kind).toBe('goal')
  })
})

it('shares the decimal mass limits between repeat drafts and shot review',()=>{
  for(const value of ['','0','-1','18 g','1e2','1.0001']){
    expect(espressoMasses(value,'34').dose).toBeFalsy()
    expect(espressoMasses('18',value).beverage).toBeFalsy()
  }
  expect(espressoMasses('18.125','34,5')).toEqual({dose:18.125,beverage:34.5})
  expect(espressoMasses('500','1000')).toEqual({dose:500,beverage:1000})
  expect(espressoMasses('500,001','1000.001')).toEqual({dose:NaN,beverage:NaN})
})

describe('espresso review: incomplete masses ask only for the missing measurement',()=>{
  const input={dose:'16',beverage:'',seconds:'32',tds:'8,3',goal:'sweetness' as const,conditions:false,strength:'unknown' as const,now:1700000000000}
  it('with known dose asks only for the next control shot output and invents no ratio or EY',()=>{
    const result=reviewEspresso(input)
    expect(result).toMatchObject({kind:'measure',ratio:null,ey:null,seconds:32,tds:8.3})
    expect(result.message).toContain('только выход (масса) следующего контрольного шота')
    expect(result.message).toContain('пропорция и расчётный EY неизвестны')
    expect(result.message).toContain('Сохрани исходные условия, насколько они известны')
    expect(result.message).toContain('сравни сладость при похожей температуре')
    expect(result.message).not.toContain('Нужны фактическая доза и масса напитка.')
    expect(result.message).not.toMatch(/\d/)
    expect(reviewEspresso({...input,goal:'bitter'}).message).toContain('сравни вкус при похожей температуре')
    expect(reviewEspresso({...input,goal:'bitter'}).message).not.toContain('сладость')
    for(const goal of ['keep','pleasant'] as const)expect(reviewEspresso({...input,goal})).toMatchObject({kind:'keep'})
  })
  it('with known output asks only for the dose and still withholds ratio and EY',()=>{
    const result=reviewEspresso({...input,dose:'',beverage:'32'})
    expect(result).toMatchObject({kind:'measure',ratio:null,ey:null})
    expect(result.message).toContain('Нужна только фактическая доза')
    expect(result.message).not.toContain('выход')
    expect(result.message).not.toContain('масса')
    expect(result.message).not.toMatch(/\d/)
  })
  it('with both masses missing asks for both',()=>{
    expect(reviewEspresso({...input,dose:''})).toMatchObject({kind:'measure',ratio:null,ey:null,message:'Нужны фактическая доза и масса напитка.'})
  })
  it('recalculates ratio and EY from real measurements once the output is filled',()=>{
    expect(reviewEspresso({...input,beverage:'32'})).toMatchObject({kind:'control',ratio:2,ey:16.6})
    expect(reviewEspresso({...input,tds:''})).toMatchObject({kind:'measure',ey:null})
    expect(reviewEspresso({...input,tds:'',beverage:'32'})).toMatchObject({kind:'control',ratio:2,ey:null})
  })
  it('keeps invalid values invalid when masses are incomplete',()=>{
    for(const [dose,beverage] of [['0','32'],['-1','32'],['NaN','32'],['16','0'],['16','-1'],['16','NaN'],['0',''],['','-1']])
      expect(reviewEspresso({...input,dose,beverage})).toMatchObject({kind:'invalid',ratio:null,ey:null})
  })
})

describe('espresso review: keep and pleasant stay exact with missing TDS or masses',()=>{
  const facts={dose:'14',beverage:'29',seconds:'24',tds:'',goal:'pleasant' as const,conditions:false,strength:'unknown' as const,now:1700000000000}
  it('keeps the exact message, ratio without TDS and no EY',()=>{
    for(const goal of ['pleasant','keep'] as const)
      expect(reviewEspresso({...facts,goal})).toMatchObject({kind:'keep',message:'Оставь текущие настройки.',ratio:29/14,ey:null,seconds:24,tds:null})
    for(const [dose,beverage] of [['','29'],['14',''],['','']] as const)
      expect(reviewEspresso({...facts,dose,beverage})).toMatchObject({kind:'keep',message:'Оставь текущие настройки.',ratio:null,ey:null})
  })
})

it('explicit cooled-only sharpness selects a same-cup control, not a directional guess',()=>{
  for(const strength of ['preserve','allow','unknown'] as const){
    const result=reviewEspresso({...sample,strength,sharpTiming:'cooled-only'})
    expect(result.kind).toBe('control')
    expect(result).not.toHaveProperty('targetG')
    expect(result.message).toMatch(/только после остывания/)
    expect(result.message).toMatch(/одну и ту же чашку/)
    expect(result.ey).toBeCloseTo(9.76*33.8/15.5)
  }
  expect(reviewEspresso({...sample,sharpTiming:'cooled-only',goal:'pleasant'}).kind).toBe('keep')
  expect(reviewEspresso({...sample,sharpTiming:'cooled-only',dose:''}).kind).toBe('measure')
  expect(reviewEspresso({...sample,sharpTiming:'hot-only'})).toMatchObject({kind:'control',message:expect.stringContaining('только в горячей чашке')})
  expect(reviewEspresso({...sample,sharpTiming:'both'}).kind).toBe('trial')
})
