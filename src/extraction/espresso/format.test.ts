import {expect,it} from 'vitest'
import {displayTrialLimit,formatReported,formatTrialTarget} from './format'
import {espressoOutputTrialV1} from './review'

it('shows reported facts without silently reducing decimal precision',()=>{
  expect(formatReported(15.55)).toBe('15,55')
  expect(formatReported(40.09)).toBe('40,09')
  expect(formatReported(25.125)).toBe('25,125')
  expect(formatReported(9.765,2)).toBe('9,765')
  expect(formatReported(15.5)).toBe('15,5')
  expect(formatReported(18)).toBe('18,0')
})
it('never offers an input above the immutable v1 bound at any supported precision',()=>{
  expect(espressoOutputTrialV1(20.125,62.052)).toBe(64.05199999999999)
  expect(formatTrialTarget(42.09)).toBe('42,09')
  expect(formatTrialTarget(64.05199999999999)).toBe('64,051')
  for(let milli=2500;milli<=240000;milli++){
    const source=milli/1000
    const target=espressoOutputTrialV1(40,source)
    if(target===null)continue
    const displayed=displayTrialLimit(target)
    expect(displayed).toBeGreaterThan(source)
    expect(displayed).toBeLessThanOrEqual(target)
    expect(target-displayed).toBeLessThanOrEqual(.0010000001)
    expect(Number(displayed.toFixed(3))).toBe(displayed)
  }
})
