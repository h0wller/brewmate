import { describe, expect, it } from 'vitest'
import type { BrewLog } from '../types'
import { tasteForGrindLog } from './taste'

describe('tasteForGrindLog', () => {
  it('uses a taste field only when its v1 provenance is a valid user report', () => {
    const log: BrewLog = {
      id: 'reported', title: 'V60', method: 'v60', doseG: 15, waterG: 250, tempC: 92,
      steps: [], startedAt: 1, durationS: 180, createdAt: 181,
      taste: 'sour',
      provenance: { version: 1, fields: { taste: { kind: 'user_reported', capturedAtMs: 1 } } },
    }
    expect(tasteForGrindLog(log)).toBe('sour')
  })

  it('ignores legacy and rating-only taste values when opening Grind Help', () => {
    const legacy: BrewLog = {
      id: 'legacy', title: 'V60', method: 'v60', doseG: 15, waterG: 250, tempC: 92,
      steps: [], startedAt: 1, durationS: 180, createdAt: 181, taste: 'sour',
    }
    const ratingOnly: BrewLog = {
      ...legacy,
      id: 'rating-only',
      taste: 'balanced',
      rating: 5,
      provenance: { version: 1, fields: { rating: { kind: 'user_reported', capturedAtMs: 1 } } },
    }
    expect(tasteForGrindLog(legacy)).toBeUndefined()
    expect(tasteForGrindLog(ratingOnly)).toBeUndefined()
  })

  it('ignores malformed and future provenance rather than seeding a grind recommendation', () => {
    const malformed: BrewLog = {
      id: 'malformed', title: 'V60', method: 'v60', doseG: 15, waterG: 250, tempC: 92,
      steps: [], startedAt: 1, durationS: 180, createdAt: 181, taste: 'bitter',
      provenance: { version: 1, fields: { taste: { kind: 'user_reported', capturedAtMs: -1 } } } as never,
    }
    const future: BrewLog = {
      ...malformed,
      id: 'future',
      taste: 'balanced',
      provenance: { version: 2, fields: { taste: { kind: 'user_reported', capturedAtMs: 1 } } } as never,
    }
    expect(tasteForGrindLog(malformed)).toBeUndefined()
    expect(tasteForGrindLog(future)).toBeUndefined()
  })
})
