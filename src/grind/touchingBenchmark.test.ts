import { describe, expect, it } from 'vitest'
import { proposeTouchingPartition } from './touchingExperiment'

// Characterization, not an acceptance claim. Labels are deliberately assigned
// by the synthetic fixture author. A connected two-lobed silhouette alone
// cannot establish whether it is one grain or two touching grains.
const W = 96, H = 96
type Fixture = { group: string; mask: Uint8Array; expected: 2 | null }
function maskOf(inside: (x:number,y:number)=>boolean) {
  const mask = new Uint8Array(W*H)
  for (let y=0;y<H;y++) for(let x=0;x<W;x++) mask[y*W+x]=inside(x,y)?1:0
  return mask
}
const disc = (x:number,y:number,cx:number,cy:number,r:number) => (x-cx)**2+(y-cy)**2<=r*r
function pair(r1:number,r2:number,dx:number,dy:number) {
  return maskOf((x,y)=>disc(x,y,40,40,r1)||disc(x,y,40+dx,40+dy,r2))
}
function corpus(): Fixture[] {
  const cases: Fixture[] = []
  for(const r of [4,6,8,12]) for(const [dx,dy] of [[2*r,0],[0,2*r],[Math.round(r*Math.SQRT2),Math.round(r*Math.SQRT2)]]) {
    cases.push({group:'tangent_equal',mask:pair(r,r,dx,dy),expected:2})
  }
  for(const r of [5,7,9,12]) for(const axis of [0,1]) {
    const a=r+3,b=r
    cases.push({group:'tangent_unequal',mask:pair(a,b,axis?0:a+b,axis?a+b:0),expected:2})
  }
  for(const r of [4,6,8,12]) for(const d of [0.7,1,1.3]) {
    cases.push({group:'wide_overlap',mask:pair(r,r,Math.round(r*d),0),expected:null})
  }
  for(const r of [4,6,8,12]) {
    cases.push({group:'single_convex',mask:maskOf((x,y)=>((x-42)/r)**2+((y-40)/(r*.6))**2<=1),expected:null})
    cases.push({group:'single_convex',mask:maskOf((x,y)=>Math.abs(x-42)+Math.abs(y-40)<=r),expected:null})
    cases.push({group:'single_convex',mask:maskOf((x,y)=>Math.abs(x-42)<=r&&Math.abs(y-40)<=r*.6),expected:null})
    // Single irregular-grain surrogates, not microscopy-derived masks.
    cases.push({group:'single_lobed',mask:maskOf((x,y)=>disc(x,y,32,40,r)||disc(x,y,32+2*r,40,r)||(x>=32&&x<=32+2*r&&Math.abs(y-40)<=1)),expected:null})
    cases.push({group:'single_lobed',mask:maskOf((x,y)=>disc(x,y,32,40,r)||disc(x,y,32+2*r+2,40,r)||(x>=32&&x<=32+2*r+2&&y===40)),expected:null})
  }
  return cases
}

describe('touching experiment characterization, not release qualification (#205)', () => {
  it('records 52-case baseline and checks exact pixel conservation for every proposal', () => {
    const cases=corpus()
    expect(cases).toHaveLength(52)
    const groups: Record<string,{n:number;matched:number;split:number;abstain:number;other:number}>={}
    for(const c of cases) {
      const before=c.mask.slice()
      const p=proposeTouchingPartition(c.mask,W,H,1800)
      const out=p?.areas.length??null
      const g=groups[c.group]??={n:0,matched:0,split:0,abstain:0,other:0}
      g.n++; g.matched+=Number(out===c.expected); g.split+=Number(out!==null)
      g.abstain+=Number(out===null); g.other+=Number(out!==null&&out!==2)
      expect(c.mask).toEqual(before)
      if(p) {
        const counts=Array<number>(p.areas.length).fill(0)
        expect(p.labels.length).toBe(c.mask.length)
        for(let i=0;i<c.mask.length;i++) {
          if((p.labels[i]>0)!==Boolean(c.mask[i])) throw Error('mask mismatch')
          if(p.labels[i]) counts[p.labels[i]-1]++
        }
        expect(counts).toEqual(p.areas)
        expect(proposeTouchingPartition(c.mask,W,H,1800)).toEqual(p)
      }
    }
    console.info('TOUCHING_BENCHMARK',JSON.stringify(groups))
    // This deliberately captures the current limitations, including 8 false
    // splits. Do not interpret the green characterization as accuracy.
    // Future algorithms must publish a new benchmark comparison, not silently
    // replace this baseline or drop hard cases.
    expect(groups).toEqual({
      tangent_equal:{n:12,matched:8,split:8,abstain:4,other:0},
      tangent_unequal:{n:8,matched:8,split:8,abstain:0,other:0},
      wide_overlap:{n:12,matched:12,split:0,abstain:12,other:0},
      single_convex:{n:12,matched:12,split:0,abstain:12,other:0},
      single_lobed:{n:8,matched:0,split:8,abstain:0,other:0},
    })
  })
  it('demonstrates indistinguishable silhouettes under distinct identity hypotheses', () => {
    const touching=pair(8,8,16,0)
    // The exact same outline can be interpreted as one lobed object. There
    // is no extra boundary/appearance information in this binary input.
    const lobed=touching.slice()
    const result=proposeTouchingPartition(touching,W,H,1800)
    expect(result?.areas.length).toBe(2)
    expect(proposeTouchingPartition(lobed,W,H,1800)).toEqual(result)
  })
})
