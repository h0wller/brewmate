import { describe, expect, it } from 'vitest'
import { describeRegionTexture } from './textureExperiment'

function checker(cell: number, size = 96, low = 40, high = 100) {
  return Uint8Array.from({ length: size * size }, (_, i) =>
    ((Math.floor((i % size) / cell) + Math.floor(Math.floor(i / size) / cell)) % 2) ? high : low)
}

describe('experimental region texture descriptor (#207)', () => {
  it('distinguishes two known synthetic texture spacings at a common physical lag', () => {
    const fine = describeRegionTexture(checker(8),96,96,16)!
    const coarse = describeRegionTexture(checker(24),96,96,16)!
    expect(fine.map(p=>p.lagMm)).toEqual([0.25,0.5,1,2])
    expect(fine[0].horizontal).toBeGreaterThan(coarse[0].horizontal)
    expect(fine[0].vertical).toBeGreaterThan(coarse[0].vertical)
  })
  it('is invariant to affine brightness/contrast without clipping', () => {
    const a = checker(8)
    const original = describeRegionTexture(a,96,96,16)
    expect(original).not.toBeNull()
    expect(original).toEqual(describeRegionTexture(checker(8,96,100,220),96,96,16))
  })
  it('preserves a fixed physical texture under exact integer resampling', () => {
    const a=describeRegionTexture(checker(8),96,96,16)
    expect(a).not.toBeNull()
    expect(describeRegionTexture(checker(16,192),192,192,32)).toEqual(a)
  })
  it('retains directional information instead of reporting an isotropic diameter', () => {
    const stripes=Uint8Array.from({length:96*96},(_,i)=>Math.floor((i%96)/8)%2?100:40)
    const p=describeRegionTexture(stripes,96,96,16)!
    expect(p[0].horizontal).toBeGreaterThan(0)
    expect(p.every(x=>x.vertical===0)).toBe(true)
  })
  it('reports actual rounded lag and refuses insufficient resolution/contrast or invalid shape', () => {
    const p=describeRegionTexture(checker(8,120),120,120,17)!
    expect(p[0].actualLagMm).toBeCloseTo(4/17,12)
    expect(describeRegionTexture(checker(8),96,96,4)).toBeNull()
    expect(describeRegionTexture(new Uint8Array(96*96).fill(80),96,96,16)).toBeNull()
    expect(describeRegionTexture(checker(8,96,80,81),96,96,16)).toBeNull()
    expect(describeRegionTexture(checker(8),96,95,16)).toBeNull()
    expect(describeRegionTexture(checker(8),96,96,NaN)).toBeNull()
    expect(describeRegionTexture(checker(8),96,96,100)).toBeNull()
  })
})

describe('characterized confounders, not acceptance criteria', () => {
  it('same synthetic texture after smoothing has a different profile', () => {
    const input=checker(8)
    const smooth=input.slice()
    for(let y=1;y<95;y++) for(let x=1;x<95;x++) {
      let sum=0
      for(let dy=-1;dy<=1;dy++) for(let dx=-1;dx<=1;dx++) sum+=input[(y+dy)*96+x+dx]
      smooth[y*96+x]=Math.round(sum/9)
    }
    const before=describeRegionTexture(input,96,96,16)!
    const after=describeRegionTexture(smooth,96,96,16)!
    expect(before[0].horizontal).toBeGreaterThan(after[0].horizontal)
    expect(before[0].vertical).toBeGreaterThan(after[0].vertical)
  })
  it('a non-coffee lighting gradient can produce a non-null signal', () => {
    const gradient=Uint8Array.from({length:96*96},(_,i)=>i%96)
    const out=describeRegionTexture(gradient,96,96,16)!
    expect(out).not.toBeNull()
    expect(out[0].horizontal).toBeGreaterThan(0)
    expect(out[0].vertical).toBe(0)
  })
})
