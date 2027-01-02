import { describe, expect, it } from 'vitest'
import { measureSieveMass, type SieveMassInput } from './sieveMassMath'
const base: SieveMassInput = { mesh: '500', sample: '20', passed: '2,4', retained: '17.6' }
describe('measured sieve fraction', () => {
  it('accepts arbitrary positive mesh and both decimal separators, computes mass proportion', () => {
    expect(measureSieveMass(base)).toEqual({ result: { meshUm: 500, sampleMg: 20000, passedMg: 2400, retainedMg: 17600, percent: 12 } })
    const tiny = measureSieveMass({ mesh: '501.25', sample: '0,3', passed: '0,1', retained: '0,2' })
    expect(tiny).toHaveProperty('result.sampleMg', 300)
    expect(tiny).toHaveProperty('result.meshUm', 501.25)
  })
  it.each([{passed:'0',retained:'20',percent:0},{passed:'20',retained:'0',percent:100}])('accepts zero fraction', ({passed,retained,percent}) => {
    expect(measureSieveMass({...base,passed,retained})).toHaveProperty('result.percent', percent)
  })
  it('reports the recovered mass and signed deficit without normalizing', () => {
    expect(measureSieveMass({...base, retained: '17.5'})).toHaveProperty('error', expect.stringContaining('возвращено 19,9 г, разница −0,1 г'))
    expect(measureSieveMass({...base, retained: '17.7'})).toHaveProperty('error', expect.stringContaining('возвращено 20,1 г, разница +0,1 г'))
  })
  it.each([{mesh:'0'}, {sample:'0'}, {passed:'-1'}, {retained:''}, {passed:'2.4001'}, {sample:'Infinity'}, {sample:'1e2'}, {passed:'2.3'}, {passed:'3'}, {retained:'999999999999999999999999'}])('rejects invalid input or unequal balance: %o', patch => {
    expect(measureSieveMass({...base,...patch})).toHaveProperty('error')
  })
})
