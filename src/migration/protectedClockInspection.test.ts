import { describe, expect, it } from 'vitest'
import { safeCollectionClocks, safeEpochMs, safeWireClocks, type ClockCollection } from './protectedClockInspection'

const max = Number.MAX_SAFE_INTEGER
describe('shared protected clock admission (#221 C3b2a)', () => {
  it.each([0, 100, max])('accepts safe nonnegative epoch %s', value => {
    expect(safeEpochMs(value)).toBe(true)
  })
  it.each([-1, 0.5, max + 1, NaN, Infinity, '10', null])('refuses unsafe epoch %s', value => {
    expect(safeEpochMs(value)).toBe(false)
  })
  const cases: [ClockCollection, unknown][] = [
    ['recipes', [{ updatedAt: max }]],
    ['beans', [{ createdAt: -1 }]],
    ['sessions', [{ updatedAt: 0.5 }]],
    ['logs', [{ startedAt: max + 1 }]],
    ['grindChecks', [{ at: 0.5 }]],
    ['dialInProfiles', [{ savedAt: '100' }]],
    ['photoProfiles', [{ updatedAt: max + 1 }]],
    ['deleted', { marker: -1 }],
    ['extractionRecords', [{ cupAnchor: { createdAt: 0.5, startedAt: 100 } }]],
    ['retiredExtractionIds', { witness: { deletedAt: max + 1 } }],
    ['retiredExtractionIds', { witness: { cupAnchor: { startedAt: -1 } } }],
  ]
  it.each(cases)('uses the same collection predicate for %s on the wire', (key, value) => {
    expect(safeCollectionClocks(key, value)).toBe(false)
    expect(safeWireClocks({ [key]: value })).toBe(false)
  })
  it('preserves missing fields and opaque values without mutation', () => {
    const snapshot = Object.freeze({
      recipes: Object.freeze([Object.freeze({ updatedAt: max - 1, doseG: 15.5 })]),
      logs: Object.freeze([Object.freeze({ id: 'cup', opaque: Object.freeze({ createdAt: -1, tds: 9.18 }) })]),
      extractionRecords: Object.freeze([Object.freeze({ measurement: Object.freeze({ updatedAt: 0.5 }) })]),
      retiredExtractionIds: Object.freeze({ witness: Object.freeze({ deletedAt: max, cupAnchor: Object.freeze({ createdAt: 10, startedAt: 9 }) }) }),
      unrelated: Object.freeze({ updatedAt: -1 }),
    })
    const before = JSON.stringify(snapshot)
    expect(safeWireClocks(snapshot)).toBe(true)
    expect(JSON.stringify(snapshot)).toBe(before)
    expect(safeWireClocks({})).toBe(true)
  })
  it('keeps shape validation separate from selected-field admission', () => {
    expect(safeWireClocks(null)).toBe(false)
    expect(safeWireClocks([])).toBe(false)
    // These are not valid full snapshots. The clock check alone is not
    // authoritative and the existing domain validation must decide shape.
    expect(safeWireClocks({ recipes: null, deleted: [], extractionRecords: {} })).toBe(true)
  })
})
