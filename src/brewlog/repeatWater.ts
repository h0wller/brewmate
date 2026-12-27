import type { BrewLog } from '../types'
import { recordedWaterDiffers, supportsCupWater, supportsWaterPlan, waterSnapshot, type WaterSnapshot } from '../water/profiles'
import { sameWaterRecord } from './waterTrial'
import { stableJson } from '../sync/merge'

export type RepeatWaterContext =
  | { kind: 'different' | 'same' | 'unconfirmed'; planned: WaterSnapshot; actual: WaterSnapshot; target: boolean }
  | { kind: 'planned-only'; planned: WaterSnapshot; actual?: undefined; target: boolean }
  | { kind: 'recorded-only'; actual: WaterSnapshot; planned?: undefined; target: false }
  | { kind: 'none'; actual?: undefined; planned?: undefined; target: false }

// Two complete, validated recipes may use different bottles or doses even when
// their reported readings match. Part order alone is not a recipe difference.
const sortedParts = (parts: readonly unknown[]) => parts.map(stableJson).sort()
const partsDiffer = (a: readonly unknown[], b: readonly unknown[]) => {
  const left = sortedParts(a), right = sortedParts(b)
  return left.length !== right.length || left.some((part, index) => part !== right[index])
}
const baseDiffers = (a: { gh?: number; alkalinity?: number }, b: { gh?: number; alkalinity?: number }) =>
  (['gh', 'alkalinity'] as const).some(axis => a[axis] !== undefined && b[axis] !== undefined && a[axis] !== b[axis])
function instructionsDiffer(a: WaterSnapshot, b: WaterSnapshot) {
  if (a.mix && b.mix) return a.mix.finalMl !== b.mix.finalMl || baseDiffers(a.mix.base, b.mix.base) || partsDiffer(a.mix.parts, b.mix.parts)
  if (a.massMix && b.massMix) return a.massMix.finalG !== b.massMix.finalG || baseDiffers(a.massMix.base, b.massMix.base) || partsDiffer(a.massMix.parts, b.massMix.parts)
  return false
}

/** Compare recorded context, not chemical equivalence. Missing axes never mean zero or equality. */
export function repeatWaterContext(log: BrewLog): RepeatWaterContext {
  if (!supportsWaterPlan(log.method)) return { kind: 'none', target: false }
  const target = log.method === 'v60' ? waterSnapshot(log.waterTrialTarget) : undefined
  const planned = target ?? waterSnapshot(log.waterPlan)
  const actual = supportsCupWater(log.method) ? waterSnapshot(log.waterSnapshot) : undefined
  if (!planned) return actual ? { kind: 'recorded-only', actual, target: false } : { kind: 'none', target: false }
  if (!actual) return { kind: 'planned-only', planned, target: !!target }
  // The existing comparison recognizes differences on jointly recorded axes and labels.
  // Unequal partial snapshots are not proof that the water was different.
  // Canonical equality alone can hide a damaged or future field. Compare raw
  // evidence to its projection only to detect omissions, not to infer chemistry.
  const completeRecords = stableJson(target ? log.waterTrialTarget : log.waterPlan) === stableJson(planned) &&
    stableJson(log.waterSnapshot) === stableJson(actual)
  const orderedRecord = (record: WaterSnapshot) => ({ ...record,
    ...(record.mix ? { mix: { ...record.mix, parts: sortedParts(record.mix.parts) } } : {}),
    ...(record.massMix ? { massMix: { ...record.massMix, parts: sortedParts(record.massMix.parts) } } : {}),
  })
  const exactRecord = sameWaterRecord(planned, actual) || stableJson(orderedRecord(planned)) === stableJson(orderedRecord(actual))
  const kind = recordedWaterDiffers(planned, actual) || instructionsDiffer(planned, actual) ? 'different'
    : completeRecords && exactRecord ? 'same' : 'unconfirmed'
  return { kind, planned, actual, target: !!target }
}
