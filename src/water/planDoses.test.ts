import { describe, expect, it } from 'vitest'
import { stockFromSaltByMass } from './concentrates'
import { planConcentrateDoses, type DosePlanInput } from './planDoses'

const massStocks = () => ({
  ca: stockFromSaltByMass('CaCl2-2H2O', 3.7, 501.2).gh,
  mg: stockFromSaltByMass('MgSO4-7H2O', 6.15, 502.6).gh,
  buffer: stockFromSaltByMass('NaHCO3', 4.6, 520).alkalinity,
})
const base0 = { gh: 0, alkalinity: 0 }
const input = (over: Partial<DosePlanInput> = {}): DosePlanInput => ({
  unit: 'mass', final: 1000, base: base0, target: { gh: 60, alkalinity: 25 },
  hardnessShareCa: 1 / 3, stocks: massStocks(), step: 0.1, ...over,
})

describe('planConcentrateDoses · mass basis (g / kg, mg/kg)', () => {
  it('matches the independent 1 kg example after 0.1 g rounding', () => {
    const r = planConcentrateDoses(input())
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.doses.ca).toBeCloseTo(4.0, 5)
    expect(r.doses.mg).toBeCloseTo(8.1, 5)
    expect(r.doses.buffer).toBeCloseTo(4.7, 5)
    expect(r.baseTopUp).toBeCloseTo(983.2, 5)
    expect(r.actual.gh).toBeCloseTo(60.35, 1)
    expect(r.actual.alkalinity).toBeCloseTo(24.77, 1)
  })
  it('accounts for a non-zero base displaced by the doses', () => {
    const r = planConcentrateDoses(input({ base: { gh: 20, alkalinity: 10 } }))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.baseTopUp).toBeCloseTo(989.0, 5)
    expect(r.actual.gh).toBeCloseTo(60.18, 1)
    expect(r.actual.alkalinity).toBeCloseTo(25.17, 1)
  })
})

describe('planConcentrateDoses · buffer only, zero hardness target', () => {
  it('distillate + GH 0 / alkalinity 25 with only a buffer bottle succeeds with zero Ca and Mg', () => {
    const r = planConcentrateDoses(input({
      target: { gh: 0, alkalinity: 25 },
      stocks: { ca: 0, mg: 0, buffer: massStocks().buffer },
    }))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.doses.ca).toBe(0)
    expect(r.doses.mg).toBe(0)
    expect(r.doses.buffer).toBeCloseTo(4.7, 5)
    expect(r.baseTopUp).toBeCloseTo(995.3, 5)
    expect(r.actual.gh).toBe(0)
    expect(r.actual.alkalinity).toBeCloseTo(24.77, 1)
  })
  it('the chosen calcium share is ignored when no hardness is needed', () => {
    for (const share of [0, 0.5, 1]) {
      const r = planConcentrateDoses(input({
        target: { gh: 0, alkalinity: 25 }, hardnessShareCa: share,
        stocks: { ca: 0, mg: 0, buffer: massStocks().buffer },
      }))
      expect(r.ok).toBe(true)
    }
  })
  it('uses only buffer if dilution of a known nonzero GH reaches both targets', () => {
    const r = planConcentrateDoses(input({
      base: { gh: 50, alkalinity: 0 }, target: { gh: 45, alkalinity: 100 },
      stocks: { ca: 0, mg: 0, buffer: 1000 },
    }))
    expect(r).toMatchObject({
      ok: true, doses: { ca: 0, mg: 0, buffer: 100 }, baseTopUp: 900,
      actual: { gh: 45, alkalinity: 100 },
    })
  })
  it('still asks for a buffer when alkalinity is wanted and none is selected', () => {
    expect(planConcentrateDoses(input({ target: { gh: 0, alkalinity: 25 }, stocks: { ca: 0, mg: 0, buffer: 0 } })))
      .toEqual({ ok: false, reason: 'missing-bottle' })
  })
})

describe('planConcentrateDoses · volume basis (mL / L, mg/L)', () => {
  it('reproduces 20 / 40 / 25 mL with 915 mL base at 1000 mg/L stocks', () => {
    const r = planConcentrateDoses(input({ unit: 'volume', stocks: { ca: 1000, mg: 1000, buffer: 1000 }, step: 1 }))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.doses).toEqual({ ca: 20, mg: 40, buffer: 25 })
    expect(r.baseTopUp).toBe(915)
    expect(r.actual).toEqual({ gh: 60, alkalinity: 25 })
  })
})

describe('planConcentrateDoses · rounding never overfills the final amount', () => {
  const tiny = input({ unit: 'volume', final: 10, target: { gh: 500, alkalinity: 500 },
    hardnessShareCa: 0.5, stocks: { ca: 1000, mg: 1000, buffer: 1000 }, step: 1 })
  it('refuses the overfilled mixture instead of throwing in mixWater', () => {
    expect(planConcentrateDoses(tiny)).toEqual({ ok: false, reason: 'rounding-overflow' })
  })
  it('still returns a mixture when the rounded doses fit', () => {
    const r = planConcentrateDoses({ ...tiny, target: { gh: 600, alkalinity: 400 } })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.doses).toEqual({ ca: 3, mg: 3, buffer: 4 })
    expect(r.baseTopUp).toBe(0)
    expect(r.actual).toEqual({ gh: 600, alkalinity: 400 })
  })
})

describe('planConcentrateDoses · base already meets the target', () => {
  it('returns zero doses even with no bottles', () => {
    const r = planConcentrateDoses(input({ final: 10, base: { gh: 500, alkalinity: 500 },
      target: { gh: 500, alkalinity: 500 }, stocks: { ca: 0, mg: 0, buffer: 0 } }))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.doses).toEqual({ ca: 0, mg: 0, buffer: 0 })
    expect(r.baseTopUp).toBe(10)
    expect(r.actual).toEqual({ gh: 500, alkalinity: 500 })
  })
})

describe('planConcentrateDoses · boundaries explain, never emit negative doses', () => {
  it('refuses an unknown base instead of assuming zero', () => {
    expect(planConcentrateDoses(input({ base: { gh: 0 } }))).toEqual({ ok: false, reason: 'unknown-base' })
  })
  it('explains a target below what the base already delivers', () => {
    expect(planConcentrateDoses(input({ base: { gh: 80, alkalinity: 30 } }))).toEqual({ ok: false, reason: 'unreachable' })
  })
  it('explains insufficient concentration rather than overfilling', () => {
    const s = massStocks()
    expect(planConcentrateDoses(input({ stocks: { ca: s.ca / 100, mg: s.mg / 100, buffer: s.buffer / 100 } })))
      .toEqual({ ok: false, reason: 'insufficient-concentration' })
  })
})
