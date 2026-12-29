import { describe, expect, it } from 'vitest'
import { waterProfilesFrom, waterSnapshot, massMixDiffers, recordedWaterDiffers, describeWater, type WaterProfile } from './profiles'
import { stockFromSaltByMass } from './concentrates'
import { massMixComposition, type MassMixRecipe } from './massMix'

const massMix: MassMixRecipe = {
  unit: 'mass', finalG: 1000, base: { gh: 0, alkalinity: 0 },
  parts: [
    { name: 'Кальций', axis: 'gh', concentrationMgKg: stockFromSaltByMass('CaCl2-2H2O', 3.7, 501.2).gh, g: 4.0 },
    { name: 'Магний', axis: 'gh', concentrationMgKg: stockFromSaltByMass('MgSO4-7H2O', 6.15, 502.6).gh, g: 8.1 },
    { name: 'Буфер', axis: 'alkalinity', concentrationMgKg: stockFromSaltByMass('NaHCO3', 4.6, 520).alkalinity, g: 4.7 },
  ],
}
const comp = massMixComposition(massMix).final
const massProfile: WaterProfile = { id: 'm', name: 'Массовая смесь', unit: 'mass', ghMgKg: comp.gh, alkalinityMgKg: comp.alkalinity, massMix }

describe('mass water profile · honest units end to end', () => {
  it('round-trips a mass profile without touching the mg/L fields', () => {
    const [r] = waterProfilesFrom({ waterProfiles: [massProfile] })
    expect(r.unit).toBe('mass')
    expect(r.ghMgKg).toBeCloseTo(60.35, 1)
    expect(r.alkalinityMgKg).toBeCloseTo(24.77, 1)
    expect(r.gh).toBeUndefined()
    expect(r.alkalinity).toBeUndefined()
    expect(r.massMix).toEqual(massMix)
  })
  it('snapshot keeps mass fields and the verified instruction', () => {
    const s = waterSnapshot(massProfile)!
    expect(s.unit).toBe('mass')
    expect(s.ghMgKg).toBeCloseTo(60.35, 1)
    expect(s.gh).toBeUndefined()
    expect(s.massMix).toEqual(massMix)
    expect(describeWater(massProfile)).toContain('мг/кг')
    expect(describeWater(massProfile)).not.toContain('мг/л')
  })
  it('a mass and a volume record with the same name are different records', () => {
    const volume = waterSnapshot({ name: 'Массовая смесь', gh: 60, alkalinity: 25 })!
    const mass = waterSnapshot(massProfile)!
    expect(recordedWaterDiffers(volume, mass)).toBe(true)
    expect(recordedWaterDiffers(mass, waterSnapshot(massProfile)!)).toBe(false)
  })
  it('rejects mass numbers hidden in volume fields and vice versa', () => {
    expect(() => waterProfilesFrom({ waterProfiles: [{ ...massProfile, gh: 60 }] })).toThrow()
    expect(() => waterProfilesFrom({ waterProfiles: [{ id: 'v', name: 'V', gh: 60, ghMgKg: 60 }] })).toThrow()
    expect(() => waterProfilesFrom({ waterProfiles: [{ ...massProfile, tds: 100 }] })).toThrow()
  })
  it('drops a damaged mass instruction but keeps the composition', () => {
    const s = waterSnapshot({ ...massProfile, massMix: { ...massMix, finalG: 5 } })!
    expect(s.massMix).toBeUndefined()
    expect(s.ghMgKg).toBeCloseTo(60.35, 1)
  })
})


describe('mass mix discrepancies are proven only by jointly known axes', () => {
  const simpleMix: MassMixRecipe = {
    unit: 'mass', finalG: 1000, base: { gh: 0, alkalinity: 0 },
    parts: [{ name: 'Кальций QA', axis: 'gh', concentrationMgKg: 1000, g: 60 }],
  }
  const profile: WaterProfile = { id: 'm', name: 'QA', unit: 'mass', ghMgKg: 8, alkalinityMgKg: 0, massMix: simpleMix }
  it('distinguishes known mismatch, exact match, and actual zero', () => {
    expect(massMixComposition(simpleMix).final).toEqual({ gh: 60, alkalinity: 0 })
    expect(massMixDiffers(profile)).toBe(true)
    expect(massMixDiffers({ ...profile, ghMgKg: 60 })).toBe(false)
    expect(massMixDiffers({ ...profile, ghMgKg: 0 })).toBe(true)
    expect(massMixDiffers({ ...profile, ghMgKg: 60, alkalinityMgKg: 8 })).toBe(true)
    expect(waterSnapshot(profile)?.massMix).toBeUndefined()
    expect(waterSnapshot({ ...profile, ghMgKg: 60 })?.massMix).toEqual(simpleMix)
  })
  it('does not turn unknown or invalid instructions into proven discrepancies', () => {
    expect(massMixDiffers({ ...profile, ghMgKg: undefined })).toBe(false)
    expect(massMixDiffers({ ...profile, massMix: { ...simpleMix, base: { alkalinity: 0 } } })).toBe(false)
    expect(massMixDiffers({ ...profile, ghMgKg: undefined, alkalinityMgKg: 8 })).toBe(true)
    expect(massMixDiffers({ ...profile, massMix: undefined })).toBe(false)
    expect(massMixDiffers({ ...profile, massMix: { ...simpleMix, finalG: 5 } })).toBe(false)
  })
})
