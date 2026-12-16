import type { BrewLog } from '../types'
import { hasOpaqueGrindFields } from './opaqueFields'
import { readSnapshotGrind } from '../grinders/grind'

// Keep malformed or extended input on its own projected record, not on a journal ID.
// The merge selects that object unchanged; opaque comparison and persistence
// both consult logForStorage so retained opaque values cannot be hidden.
const malformedGrind = new WeakMap<BrewLog, unknown>()

export function carryLogGrindSource(source: BrewLog, projection: BrewLog): BrewLog {
  const raw = malformedGrind.has(source) ? malformedGrind.get(source) : source.grind
  if (raw !== undefined && (!readSnapshotGrind(raw) || hasOpaqueGrindFields(raw))) malformedGrind.set(projection, raw)
  return projection
}

export function logForStorage(log: BrewLog): Omit<BrewLog, 'grind'> & { grind?: unknown } {
  return malformedGrind.has(log) ? { ...log, grind: malformedGrind.get(log) } : log
}
