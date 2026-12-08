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
    expect(describeRegionTexture(a,96,96,16)).toEqual(describeRegionTexture(checker(8,96,100,220),96,96,16))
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
    const p=describeRegionTexture(checker(8),96,96,17)!
    expect(p[0].actualLagMm).toBeCloseTo(4/17,12)
    expect(describeRegionTexture(checker(8),96,96,4)).toBeNull()
    expect(describeRegionTexture(new Uint8Array(96*96).fill(80),96,96,16)).toBeNull()
    expect(describeRegionTexture(checker(8,96,80,81),96,96,16)).toBeNull()
    expect(describeRegionTexture(checker(8),96,95,16)).toBeNull()
    expect(describeRegionTexture(checker(8),96,96,NaN)).toBeNull()
    expect(describeRegionTexture(checker(8),96,96,100)).toBeNull()
  })
})
