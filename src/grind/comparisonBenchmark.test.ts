import {describe,it,expect} from 'vitest'
import {compareBenchmarkTiles,type Tile,type Method} from './comparisonBenchmark'
const tile=(score:number,coverage=0.4):Tile=>({coverage,morphology:score,texture:score,spectrum:score})
const repeat=(x:Tile|null)=>(Array<Tile|null>(8).fill(x))
describe('frozen comparative benchmark decision (#207)',()=>{
  it.each(['morphology','texture','spectrum'] as Method[])('orders comparable scores symmetrically: %s',method=>{
    expect(compareBenchmarkTiles(repeat(tile(0.3)),repeat(tile(0.5)),method)).toBe('finer')
    expect(compareBenchmarkTiles(repeat(tile(0.5)),repeat(tile(0.3)),method)).toBe('coarser')
    expect(compareBenchmarkTiles(repeat(tile(0.3)),repeat(tile(0.32)),method)).toBe('indistinguishable')
  })
  it('requires at least four common qualified tiles and rejects coverage drift',()=>{
    const a=repeat(tile(0.2)),b=repeat(tile(0.8,0.6))
    expect(compareBenchmarkTiles(a,b,'morphology')).toBe('incomparable')
    expect(compareBenchmarkTiles(a,[...b.slice(0,3),null,null,null,null,null],'morphology')).toBe('incomparable')
    expect(compareBenchmarkTiles(a,[...repeat(tile(0.8)).slice(0,4),null,null,null,null],'morphology')).toBe('finer')
  })
  it('does not compare different tile positions, nonfinite scores, or extreme coverage',()=>{
    const a=[...repeat(tile(0.2)).slice(0,4),null,null,null,null]
    const b=[null,null,null,null,...repeat(tile(0.8)).slice(0,4)]
    expect(compareBenchmarkTiles(a,b,'texture')).toBe('incomparable')
    expect(compareBenchmarkTiles(repeat(tile(NaN)),repeat(tile(0.8)),'spectrum')).toBe('incomparable')
    expect(compareBenchmarkTiles(repeat(tile(0.2,0.01)),repeat(tile(0.8)),'morphology')).toBe('incomparable')
    expect(compareBenchmarkTiles(repeat(tile(0.2,0.96)),repeat(tile(0.8)),'morphology')).toBe('incomparable')
    expect(compareBenchmarkTiles(a,b.slice(0,7),'morphology')).toBe('incomparable')
  })
  it('uses only common qualified positions, not unmatched high scores',()=>{
    const a=[...repeat(tile(0.2)).slice(0,4),...repeat(tile(1)).slice(0,4)]
    const b=[...repeat(tile(0.4)).slice(0,4),null,null,null,null]
    expect(compareBenchmarkTiles(a,b,'texture')).toBe('finer')
  })
})
