import type { BrewStep } from '../types'

/**
 * Water added during one uninterrupted valve closure.
 * Targets are cumulative, so the closed amount is the last target minus the
 * target at which the valve was last opened. Undefined means the plan does not
 * describe a trustworthy closed pour.
 */
export function largestClosedPour({ steps, waterG }: { steps: BrewStep[]; waterG: number }): number | undefined {
  let previous = 0, atClosure = 0, largest = 0
  for (const { valve, pourTo } of steps) {
    if (!Number.isFinite(pourTo) || pourTo < previous) return undefined
    if (valve === 'open') atClosure = pourTo
    else if (valve === 'closed') largest = Math.max(largest, pourTo - atClosure)
    else return undefined
    previous = pourTo
  }
  return previous === waterG && waterG > 0 ? largest : undefined
}
