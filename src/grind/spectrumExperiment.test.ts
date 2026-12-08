import { describe, expect, it } from 'vitest'
import { describeRegionSpectrum } from './spectrumExperiment'

function wave(cycles: number, size=128, axis:'x'|'y'='x', offset=120, amplitude=40) {
  return Uint8Array.from({length:size*size},(_,i)=>Math.round(offset+amplitude*Math.cos(2*Math.PI*cycles*(axis==='x'?i%size:Math.floor(i/size))/size)))
}
describe('experimental spatial spectrum (#207)',()=>{
  it('separates known low and high physical spatial frequencies',()=>{
    const low=describeRegionSpectrum(wave(6),128,16)!
    const high=describeRegionSpectrum(wave(24),128,16)!
    expect(low.binCyclesPerMm).toBe(0.125)
    expect(low.bands.map(b=>b.minCyclesPerMm)).toEqual([0,0.5,1,2,4,8])
    expect(low.bands[1].fraction).toBeGreaterThan(0.95)
    expect(high.bands[3].fraction).toBeGreaterThan(0.95)
    for(const d of [low,high]){
      expect(d.bands.reduce((s,b)=>s+b.fraction,0)).toBeCloseTo(1,12)
      expect(d.bands.every(b=>b.fraction>=0&&b.fraction<=1)).toBe(true)
    }
  })
  it('reports direction separately and is rotation-consistent on synthetic stripes',()=>{
    const x=describeRegionSpectrum(wave(12),128,16)!
    const y=describeRegionSpectrum(wave(12,128,'y'),128,16)!
    expect(x.horizontalFraction).toBeGreaterThan(0.95)
    expect(y.horizontalFraction).toBeLessThan(0.05)
    for(let i=0;i<x.bands.length;i++)expect(x.bands[i].fraction).toBeCloseTo(y.bands[i].fraction,10)
  })
  it('is invariant to exact affine grayscale changes without clipping',()=>{
    const a=wave(12,128,'x',60,20)
    const b=Uint8Array.from(a,v=>v*2+20)
    const x=describeRegionSpectrum(a,128,16)!
    const y=describeRegionSpectrum(b,128,16)!
    expect(x).not.toBeNull()
    for(let i=0;i<x.bands.length;i++)expect(x.bands[i].fraction).toBeCloseTo(y.bands[i].fraction,10)
    expect(x.horizontalFraction).toBeCloseTo(y.horizontalFraction,10)
  })
  it('keeps physical frequency band at twice the sampled resolution',()=>{
    const a=describeRegionSpectrum(wave(24),128,16)!
    const b=describeRegionSpectrum(wave(24,256),256,32)!
    expect(a.binCyclesPerMm).toBe(b.binCyclesPerMm)
    expect(a.bands[3].fraction).toBeGreaterThan(0.95)
    expect(b.bands[3].fraction).toBeGreaterThan(0.95)
  })
  it('refuses invalid shape, resolution, contrast and frequency sampling',()=>{
    expect(describeRegionSpectrum(wave(6),128,16)).not.toBeNull()
    expect(describeRegionSpectrum(wave(6),127,16)).toBeNull()
    expect(describeRegionSpectrum(wave(6),128,8)).toBeNull()
    expect(describeRegionSpectrum(wave(6),128,100)).toBeNull()
    expect(describeRegionSpectrum(wave(6),128,NaN)).toBeNull()
    expect(describeRegionSpectrum(new Uint8Array(128*128).fill(70),128,16)).toBeNull()
    expect(describeRegionSpectrum(wave(6,128,'x',60,1),128,16)).toBeNull()
  })
  it('characterizes a non-coffee printed pattern and blur as confounders',()=>{
    const input=Uint8Array.from({length:128*128},(_,i)=>Math.round(120+30*Math.cos(2*Math.PI*6*(i%128)/128)+30*Math.cos(2*Math.PI*24*(i%128)/128)))
    const smooth=input.slice()
    for(let y=0;y<128;y++)for(let x=0;x<128;x++){
      let s=0
      for(let dx=-2;dx<=2;dx++)s+=input[y*128+(x+dx+128)%128]
      smooth[y*128+x]=Math.round(s/5)
    }
    const a=describeRegionSpectrum(input,128,16)!
    const b=describeRegionSpectrum(smooth,128,16)!
    expect(a.bands[3].fraction).toBeGreaterThan(b.bands[3].fraction)
    expect(b.bands[1].fraction).toBeGreaterThan(a.bands[1].fraction)
    expect(describeRegionSpectrum(wave(12),128,16)).not.toBeNull()
  })
})
