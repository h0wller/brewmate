import { describe, expect, it } from 'vitest'
import { describeMaskOpenings } from './morphologyExperiment'

function squares(cell: number, gap: number, size = 128) {
  return Uint8Array.from({length:size*size},(_,i)=>{
    const x=i%size, y=Math.floor(i/size)
    return x%(cell+gap)<cell && y%(cell+gap)<cell ? 1 : 0
  })
}
describe('experimental foreground opening retention (#207)', () => {
  it('distinguishes different visible widths with equal foreground coverage', () => {
    const a=squares(8,8), b=squares(16,16)
    expect(a.reduce((s,v)=>s+v,0)).toBe(b.reduce((s,v)=>s+v,0))
    const fine=describeMaskOpenings(a,128,128,16)!
    const coarse=describeMaskOpenings(b,128,128,16)!
    expect(fine.map(v=>v.widthMm)).toEqual([0.25,0.5,1,2])
    expect(fine.map(v=>v.retained)).toEqual([1,1,0,0])
    expect(coarse.map(v=>v.retained)).toEqual([1,1,1,0])
  })
  it('preserves the exact synthetic pattern under integer resampling', () => {
    const a=describeMaskOpenings(squares(8,8),128,128,16)
    expect(a).not.toBeNull()
    expect(describeMaskOpenings(squares(16,16,256),256,256,32)).toEqual(a)
  })
  it('does not mutate the input and removes narrow foreground bridges', () => {
    const mask=new Uint8Array(128*128)
    for(let y=20;y<36;y++)for(let x=20;x<36;x++)mask[y*128+x]=1
    for(let y=20;y<36;y++)for(let x=52;x<68;x++)mask[y*128+x]=1
    for(let x=36;x<52;x++)mask[27*128+x]=1
    const before=mask.slice()
    const out=describeMaskOpenings(mask,128,128,16)!
    expect(out[0].retained).toBeCloseTo(512/528,12)
    expect(out[2].retained).toBeCloseTo(512/528,12)
    expect(mask).toEqual(before)
  })
  it('reports actual rounded width and refuses invalid masks/scale/resolution', () => {
    const m=squares(8,8)
    expect(describeMaskOpenings(m,128,128,17)![0].actualWidthMm).toBeCloseTo(4/17,12)
    expect(describeMaskOpenings(m,128,128,4)).toBeNull()
    expect(describeMaskOpenings(m,128,128,100)).toBeNull()
    expect(describeMaskOpenings(m,127,128,16)).toBeNull()
    expect(describeMaskOpenings(m,128,128,NaN)).toBeNull()
    expect(describeMaskOpenings(new Uint8Array(128*128),128,128,16)).toBeNull()
    expect(describeMaskOpenings(new Uint8Array(128*128).fill(1),128,128,16)).toBeNull()
    const bad=m.slice();bad[0]=2
    expect(describeMaskOpenings(bad,128,128,16)).toBeNull()
  })
  it('characterizes dense packing as a confound rather than inferring grain identity', () => {
    const separate=squares(8,8)
    const packed=new Uint8Array(128*128)
    // Same number of foreground pixels, but adjacent small squares are
    // indistinguishable from a single contiguous patch in this mask.
    for(let y=0;y<64;y++)for(let x=0;x<64;x++)packed[y*128+x]=1
    expect(packed.reduce((s,v)=>s+v,0)).toBe(separate.reduce((s,v)=>s+v,0))
    expect(describeMaskOpenings(separate,128,128,16)![2].retained).toBe(0)
    expect(describeMaskOpenings(packed,128,128,16)![2].retained).toBe(1)
  })
})
