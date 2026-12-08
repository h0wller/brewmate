import { describe, expect, it } from 'vitest'
import { proposeTouchingPartition } from './touchingExperiment'

const W = 96, H = 64
function discs(...parts: [number,number,number][]) {
  const mask = new Uint8Array(W*H)
  for (let y=0;y<H;y++) for(let x=0;x<W;x++)
    if(parts.some(([cx,cy,r])=>(x-cx)**2+(y-cy)**2<=r*r)) mask[y*W+x]=1
  return mask
}
describe('experimental narrow-neck partition (#205)', () => {
  it('splits a tangent pair without inventing or losing foreground pixels', () => {
    const mask=discs([32,32,8],[48,32,8])
    const before=mask.slice()
    const p=proposeTouchingPartition(mask,W,H,550)!
    expect(p).not.toBeNull()
    expect(p.areas).toHaveLength(2)
    expect(p.areas.reduce((a,b)=>a+b,0)).toBe(mask.reduce((a,b)=>a+b,0))
    for(let i=0;i<mask.length;i++) expect(p.labels[i]>0).toBe(mask[i]===1)
    expect(p.areas[0]).toBeGreaterThan(180)
    expect(p.areas[1]).toBeGreaterThan(180)
    expect(mask).toEqual(before)
  })
  it('retains two different-sized cores rather than forcing equal size', () => {
    const p=proposeTouchingPartition(discs([30,32,11],[48,32,7]),W,H,550)!
    expect(p).not.toBeNull()
    expect(p.areas).toHaveLength(2)
    const sorted=[...p.areas].sort((a,b)=>a-b)
    expect(sorted[1]/sorted[0]).toBeGreaterThan(2)
  })
  it('does not split a single circular grain, a compact rectangle or ring', () => {
    expect(proposeTouchingPartition(discs([42,32,12]),W,H,550)).toBeNull()
    const box=new Uint8Array(W*H)
    for(let y=25;y<39;y++)for(let x=25;x<50;x++) box[y*W+x]=1
    expect(proposeTouchingPartition(box,W,H,550)).toBeNull()
    const ring=discs([42,32,12])
    for(let y=0;y<H;y++)for(let x=0;x<W;x++) if((x-42)**2+(y-32)**2<6**2)ring[y*W+x]=0
    expect(proposeTouchingPartition(ring,W,H,550)).toBeNull()
  })
  it('refuses substantial overlap, disconnected input and oversized pile', () => {
    expect(proposeTouchingPartition(discs([40,32,10],[48,32,10]),W,H,550)).toBeNull()
    expect(proposeTouchingPartition(discs([20,32,8],[65,32,8]),W,H,550)).toBeNull()
    expect(proposeTouchingPartition(discs([42,32,28]),W,H,550)).toBeNull()
  })
  it('refuses invalid dimensions and tiny fragments', () => {
    expect(proposeTouchingPartition(new Uint8Array(2),W,H,550)).toBeNull()
    expect(proposeTouchingPartition(discs([40,32,1],[42,32,1]),W,H,550)).toBeNull()
    expect(proposeTouchingPartition(discs([32,32,8],[48,32,8]),W,H,NaN)).toBeNull()
  })
})
