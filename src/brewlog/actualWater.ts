import type { BrewLog } from '../types'
import { supportsCupWater, waterSnapshot } from '../water/profiles'
import { stableJson } from '../sync/merge'
import { hasMoccamasterWaterSelection } from './provenance'

/** A valid user-selected snapshot is descriptive, not a sensor measurement.
 * Do not turn legacy/opaque machine records into confirmed selections. */
export function actualCupWater(log: BrewLog) {
  if (!supportsCupWater(log.method)) return
  const actual = waterSnapshot(log.waterSnapshot)
  if (log.method === 'moccamaster' && (!hasMoccamasterWaterSelection(log) ||
      !actual || stableJson(actual) !== stableJson(log.waterSnapshot))) return
  return actual
}
