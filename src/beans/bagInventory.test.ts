import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { replayBagInventory } from './bagInventory'
import type { BagEvent, BagOpening } from './bagInventory'

const opening: BagOpening = { bagId: 'bag-1', beanId: 'bean-1', initialMg: 100_000 }
const cup = (id: string, doseMg: number | null, portionId: string | null = null): BagEvent =>
  ({ kind: 'saved-cup', id, doseMg, portionId })
const freeze = (id: string, portionId: string, massMg: number): BagEvent =>
  ({ kind: 'freeze', id, portionId, massMg, atMs: 1 })
const thaw = (id: string, portionId: string): BagEvent =>
  ({ kind: 'thaw', id, portionId, atMs: 2 })
const correction = (id: string, cupId: string, expectedDoseMg: number | null, doseMg: number | null): BagEvent =>
  ({ kind: 'correct-cup', id, cupId, expectedDoseMg, doseMg, reason: 'weighed again' })
const portioned = ['p1', 'p2', 'p3', 'p4'].map(id => freeze('freeze-' + id, id, 20_000))

describe('bag inventory replay (milligrams)', () => {
  it('conserves mass when freezing four portions and consuming a saved cup', () => {
    const s = replayBagInventory(opening, [...portioned, cup('e1', 12_000, 'p1')])
    expect(s).toMatchObject({ remainingMg: 88_000, freeMg: 20_000, knownCupConsumptionMg: 12_000, unknownCupCount: 0 })
    expect(s.portions.map(p => p.remainingMg)).toEqual([8_000, 20_000, 20_000, 20_000])
  })
  it('thaws only the remainder and can re-freeze without duplicating mass', () => {
    const events = [...portioned, cup('e1', 12_000, 'p1'), thaw('thaw-p1', 'p1'), cup('e2', 5_000)]
    expect(replayBagInventory(opening, events)).toMatchObject({ remainingMg: 83_000, freeMg: 23_000 })
    const s = replayBagInventory(opening, [...events, freeze('refreeze', 'p5', 8_000)])
    expect(s).toMatchObject({ remainingMg: 83_000, freeMg: 15_000 })
    expect(s.portions.find(p => p.id === 'p1')).toMatchObject({ remainingMg: 0, thawedAtMs: 2 })
    expect(s.portions.find(p => p.id === 'p5')).toMatchObject({ remainingMg: 8_000 })
  })
  it('uses explicit dose corrections and voids, not additional deductions', () => {
    const events = [cup('e1', 12_000), correction('c1', 'e1', 12_000, 15_000), correction('c2', 'e1', 15_000, 10_000)]
    expect(replayBagInventory(opening, events)).toMatchObject({ remainingMg: 90_000, knownCupConsumptionMg: 10_000 })
    expect(replayBagInventory(opening, [cup('e1', 12_000), { kind: 'void-cup', id: 'v1', cupId: 'e1', expectedDoseMg: 12_000, reason: 'saved by mistake' }]))
      .toMatchObject({ remainingMg: 100_000, knownCupConsumptionMg: 0 })
  })
  it('keeps consumption after deletion of the saved cup from journal history', () => {
    const history = [{ id: 'e1', doseMg: 12_000 }]
    const events = history.map(c => cup(c.id, c.doseMg))
    history.splice(0, 1)
    expect(replayBagInventory(opening, events).remainingMg).toBe(88_000)
  })
  it('accounts for loss and manual signed correction separately', () => {
    const events: BagEvent[] = [cup('e1', 12_000), { kind: 'loss', id: 'l1', portionId: null, massMg: 3_000, reason: 'spilled' }]
    expect(replayBagInventory(opening, events)).toMatchObject({ remainingMg: 85_000, knownCupConsumptionMg: 12_000, lossMg: 3_000 })
    expect(replayBagInventory(opening, [...events, { kind: 'adjust', id: 'a1', portionId: null, deltaMg: 2_000, reason: 'remeasured' }]))
      .toMatchObject({ remainingMg: 87_000, manualDeltaMg: 2_000, lossMg: 3_000, knownCupConsumptionMg: 12_000 })
  })
  it('retains unknown stock and unknown dose without losing known consumption', () => {
    expect(replayBagInventory({ ...opening, initialMg: null }, [cup('e1', 12_000)]))
      .toMatchObject({ remainingMg: null, freeMg: null, knownCupConsumptionMg: 12_000 })
    const events = [cup('e1', null), cup('e2', 5_000)]
    expect(replayBagInventory(opening, events)).toMatchObject({ remainingMg: null, freeMg: null, knownCupConsumptionMg: 5_000, unknownCupCount: 1 })
    expect(replayBagInventory(opening, [...events, correction('c1', 'e1', null, 12_000)]))
      .toMatchObject({ remainingMg: 83_000, unknownCupCount: 0 })
    expect(replayBagInventory(opening, [...portioned, cup('e1', null, 'p1')]))
      .toMatchObject({ remainingMg: null, freeMg: 20_000, unknownCupCount: 1 })
  })
  it('deduplicates exact events and refuses contradictory IDs and stale corrections', () => {
    const e = cup('e1', 12_000)
    expect(replayBagInventory(opening, [e, { ...e }]).remainingMg).toBe(88_000)
    expect(() => replayBagInventory(opening, [e, cup('e1', 15_000)])).toThrow(/conflict/)
    expect(() => replayBagInventory(opening, [e, correction('c1', 'e1', 10_000, 15_000)])).toThrow(/stale/)
    expect(() => replayBagInventory(opening, [e, correction('c1', 'e1', 12_000, 15_000), correction('c2', 'e1', 12_000, 10_000)])).toThrow(/stale/)
    const c = correction('c1', 'e1', 12_000, 10_000)
    expect(replayBagInventory(opening, [e, c, c]).remainingMg).toBe(90_000)
  })
  it('allows negative actual remaining and flags discrepancy, but refuses impossible allocation', () => {
    expect(replayBagInventory(opening, [cup('e1', 101_000)]))
      .toMatchObject({ remainingMg: -1_000, freeMg: -1_000, discrepancy: true })
    expect(replayBagInventory(opening, [...portioned, cup('e1', 21_000, 'p1')]))
      .toMatchObject({ remainingMg: 79_000, discrepancy: true })
    expect(() => replayBagInventory(opening, [freeze('f1', 'p1', 100_001)])).toThrow(/available/)
    expect(() => replayBagInventory(opening, [...portioned, freeze('f5', 'p5', 20_001)])).toThrow(/available/)
    expect(replayBagInventory(opening, [cup('e1', null), freeze('f1', 'p1', 1)])).toMatchObject({ remainingMg: null, freeMg: null })
    expect(() => replayBagInventory(opening, [cup('e1', null), freeze('f1', 'p1', 100_001)])).toThrow(/available/)
  })
  it('adjusts a thawed cup in free stock and refuses repeated or invalid transfers', () => {
    const events = [...portioned, cup('e1', 12_000, 'p1'), thaw('t1', 'p1')]
    expect(replayBagInventory(opening, [...events, correction('c1', 'e1', 12_000, 15_000)]))
      .toMatchObject({ remainingMg: 85_000, freeMg: 25_000 })
    expect(() => replayBagInventory(opening, [...events, cup('e2', 2_000, 'p1')])).toThrow(/thawed/)
    expect(() => replayBagInventory(opening, [...events, thaw('t2', 'p1')])).toThrow(/thawed/)
    expect(() => replayBagInventory(opening, [...events, freeze('f2', 'p1', 1)])).toThrow(/portion ID/)
    expect(() => replayBagInventory(opening, [...portioned, cup('e1', null, 'p1'), thaw('t1', 'p1')])).toThrow(/unknown/)
  })
  it('allows weighed frozen portions from unknown stock, then establishes exact free and total by measuring', () => {
    const unknownOpening = { ...opening, initialMg: null }
    const before = [...portioned, cup('e1', 12_000, 'p1')]
    expect(replayBagInventory(unknownOpening, before)).toMatchObject({
      freeMg: null, remainingMg: null, portions: [{ remainingMg: 8_000 }, { remainingMg: 20_000 }, { remainingMg: 20_000 }, { remainingMg: 20_000 }],
    })
    const measure: BagEvent = { kind: 'reconcile', id: 'm1', portionId: null, expectedRemainingMg: null, measuredMg: 18_000, reason: 'weighed free stock' }
    const events = [...before, measure]
    expect(replayBagInventory(unknownOpening, [...events, { ...measure }])).toMatchObject({
      freeMg: 18_000, remainingMg: 86_000, knownCupConsumptionMg: 12_000, reconciliationCount: 1,
    })
    expect(() => replayBagInventory(unknownOpening, [...events, { ...measure, measuredMg: 17_000 }])).toThrow(/conflict/)
    expect(() => replayBagInventory(unknownOpening, [...events, { ...measure, id: 'm2' }])).toThrow(/stale/)
    expect(() => replayBagInventory(unknownOpening, [...events, freeze('f5', 'p5', 18_001)])).toThrow(/available/)
    expect(replayBagInventory(unknownOpening, [...events, cup('e2', null)])).toMatchObject({
      freeMg: null, remainingMg: null, unknownCupCount: 1,
    })
  })
  it('corrects historical dose without retroactively changing the measured location', () => {
    const measured: BagEvent = { kind: 'reconcile', id: 'm1', portionId: null, expectedRemainingMg: null, measuredMg: 18_000, reason: 'weighed free stock' }
    const events = [cup('e1', null), measured]
    expect(replayBagInventory(opening, events)).toMatchObject({ remainingMg: 18_000, unknownCupCount: 1 })
    const corrected = [...events, correction('c1', 'e1', null, 12_000)]
    expect(replayBagInventory(opening, [...corrected, correction('c2', 'e1', 12_000, 15_000)]))
      .toMatchObject({ remainingMg: 18_000, knownCupConsumptionMg: 15_000, unknownCupCount: 0 })
    expect(() => replayBagInventory(opening, [...corrected, correction('c2', 'e1', null, 15_000)])).toThrow(/stale/)
    expect(replayBagInventory(opening, [...corrected, { kind: 'void-cup', id: 'v1', cupId: 'e1', expectedDoseMg: 12_000, reason: 'mistake' }]))
      .toMatchObject({ remainingMg: 18_000, knownCupConsumptionMg: 0 })
    expect(replayBagInventory(opening, [...corrected, cup('e2', 4_000), correction('c3', 'e2', 4_000, 5_000)]))
      .toMatchObject({ remainingMg: 13_000, knownCupConsumptionMg: 17_000 })
  })
  it('separates measured portion and free stock, including later thaw and corrections', () => {
    const pMeasure: BagEvent = { kind: 'reconcile', id: 'm1', portionId: 'p1', expectedRemainingMg: null, measuredMg: 8_000, reason: 'weighed portion' }
    const events = [...portioned, cup('e1', null, 'p1'), pMeasure, thaw('t1', 'p1'), correction('c1', 'e1', null, 12_000)]
    expect(replayBagInventory(opening, events)).toMatchObject({ remainingMg: 88_000, freeMg: 28_000, knownCupConsumptionMg: 12_000 })
    const afterThaw = [...portioned, cup('e1', 12_000, 'p1'), thaw('t1', 'p1')]
    const freeMeasure: BagEvent = { kind: 'reconcile', id: 'm1', portionId: null, expectedRemainingMg: 28_000, measuredMg: 27_000, reason: 'weighed free' }
    expect(replayBagInventory(opening, [...afterThaw, freeMeasure, correction('c1', 'e1', 12_000, 15_000)]))
      .toMatchObject({ remainingMg: 87_000, freeMg: 27_000, knownCupConsumptionMg: 15_000 })
    expect(replayBagInventory(opening, [...portioned, cup('e1', 12_000, 'p1'),
      { ...freeMeasure, expectedRemainingMg: 20_000, measuredMg: 18_000 }, correction('c1', 'e1', 12_000, 15_000)]))
      .toMatchObject({ freeMg: 18_000, remainingMg: 83_000, knownCupConsumptionMg: 15_000 })
  })
  it('reconciliation explicitly resolves discrepancy and validates mass and reason', () => {
    const e = cup('e1', 101_000)
    const measured: BagEvent = { kind: 'reconcile', id: 'm1', portionId: null, expectedRemainingMg: -1000, measuredMg: 0, reason: 'empty bag' }
    expect(replayBagInventory(opening, [e, measured])).toMatchObject({ remainingMg: 0, discrepancy: false, manualDeltaMg: 0, knownCupConsumptionMg: 101_000 })
    expect(() => replayBagInventory(opening, [e, { ...measured, measuredMg: -1 }])).toThrow(/mass/)
    expect(() => replayBagInventory(opening, [e, { ...measured, reason: '' }])).toThrow(/reason/)
  })
  it('is deterministic across JSON round trips and does not mutate input', () => {
    const events = Object.freeze([...portioned.map(e => Object.freeze(e)), Object.freeze(cup('e1', 12_000, 'p1'))])
    const snapshot = JSON.stringify(events)
    expect(replayBagInventory(opening, events)).toEqual(replayBagInventory(opening, JSON.parse(snapshot)))
    expect(JSON.stringify(events)).toBe(snapshot)
    expect(replayBagInventory(opening, [cup('e1', 1), cup('e2', 2)]).remainingMg).toBe(99_997)
  })
  it('voids an unknown dose explicitly and never fabricates initial stock from a delta', () => {
    expect(replayBagInventory(opening, [cup('e1', null), { kind: 'void-cup', id: 'v1', cupId: 'e1', expectedDoseMg: null, reason: 'duplicate journal entry' }]))
      .toMatchObject({ remainingMg: 100_000, unknownCupCount: 0 })
    expect(replayBagInventory({ ...opening, initialMg: null }, [
      { kind: 'adjust', id: 'a1', portionId: null, deltaMg: 5_000, reason: 'added beans' },
    ])).toMatchObject({ remainingMg: null, freeMg: null, manualDeltaMg: 5_000 })
    expect(() => replayBagInventory(opening, [cup('e1', 12_000), { kind: 'void-cup', id: 'v1', cupId: 'e1', expectedDoseMg: 12_000, reason: 'mistake' }, correction('c1', 'e1', 12_000, 10_000)])).toThrow(/voided/)
  })
  it('conserves integer mass across arbitrary freeze, consume, thaw and correction sequences', () => {
    fc.assert(fc.property(
      fc.integer({ min: 1, max: 100_000 }),
      fc.integer({ min: 1, max: 100_000 }),
      fc.integer({ min: 1, max: 100_000 }),
      fc.integer({ min: 1, max: 100_000 }),
      (allocation, firstDose, correctedDose, freeDose) => {
        const initialMg = allocation + freeDose
        const base = { ...opening, initialMg }
        const events = [
          freeze('f1', 'p1', allocation),
          cup('e1', Math.min(firstDose, allocation), 'p1'),
          thaw('t1', 'p1'),
          correction('c1', 'e1', Math.min(firstDose, allocation), correctedDose),
          cup('e2', freeDose),
        ]
        const result = replayBagInventory(base, events)
        expect(result.remainingMg).toBe(initialMg - correctedDose - freeDose)
        expect(result.freeMg).toBe(result.remainingMg)
        expect(result.portions[0].remainingMg).toBe(0)
        expect(result.discrepancy).toBe(correctedDose > allocation)
      },
    ), { seed: 454, numRuns: 200 })
  })
  it('rejects unsafe/invalid mass rather than allowing NaN, fractional or overflow values', () => {
    for (const bad of [NaN, Infinity, -1, 0, 0.1, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => replayBagInventory(opening, [cup('e1', bad)])).toThrow(/mass/)
    }
    expect(() => replayBagInventory({ ...opening, initialMg: NaN }, [])).toThrow(/mass/)
    expect(() => replayBagInventory({ ...opening, initialMg: Number.MAX_SAFE_INTEGER }, [
      { kind: 'adjust', id: 'a1', portionId: null, deltaMg: 1, reason: 'reweighed' },
    ])).toThrow(/overflow/)
    expect(replayBagInventory({ ...opening, initialMg: 0 }, []).remainingMg).toBe(0)
  })
})
