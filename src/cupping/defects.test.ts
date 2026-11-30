import { describe, expect, it } from 'vitest'
import { emptyLot, removeLotDefect, updateLotDefect } from './sca'

describe('cupping defect review', () => {
  it('invalidates the review when an existing defect is edited', () => {
    const lot = emptyLot('A')
    lot.defects = [{ id: 'd1', type: 'taint', intensity: 1, cups: 1 }]
    lot.defectsReviewed = true

    const updated = updateLotDefect(lot, 'd1', { intensity: 2 })

    expect(updated.defects[0].intensity).toBe(2)
    expect(updated.defectsReviewed).toBe(false)
  })

  it('invalidates the review when a defect is removed', () => {
    const lot = emptyLot('A')
    lot.defects = [{ id: 'd1', type: 'taint', intensity: 1, cups: 1 }]
    lot.defectsReviewed = true

    const updated = removeLotDefect(lot, 'd1')

    expect(updated.defects).toEqual([])
    expect(updated.defectsReviewed).toBe(false)
  })

  it('keeps a review unchanged when an unknown defect id is edited or removed', () => {
    const lot = emptyLot('A')
    lot.defectsReviewed = true

    expect(updateLotDefect(lot, 'missing', { intensity: 2 })).toBe(lot)
    expect(removeLotDefect(lot, 'missing')).toBe(lot)
  })
})
