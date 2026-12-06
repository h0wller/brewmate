import type { BrewLog } from '../types'
import { readSnapshotGrind } from '../grinders/grind'

// Keep malformed input on its own projected record, not on a journal ID.
// The merge selects that object unchanged; comparison sees only the projection.
const malformedGrind = new WeakMap<BrewLog, unknown>()

export function carryLogGrindSource(source: BrewLog, projection: BrewLog): BrewLog {
  const raw = malformedGrind.has(source) ? malformedGrind.get(source) : source.grind
  if (raw !== undefined && !readSnapshotGrind(raw)) malformedGrind.set(projection, raw)
  return projection
}

export function logForStorage(log: BrewLog): Omit<BrewLog, 'grind'> & { grind?: unknown } {
  return malformedGrind.has(log) ? { ...log, grind: malformedGrind.get(log) } : log
}
