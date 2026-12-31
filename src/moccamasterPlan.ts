import { methodSteps, type MoccamasterMode } from './beans/engine'
import type { BrewStep } from './types'

// Keep the timer and public recipe projection on the same conservative
// evidence: the exact generated instructions AND their step geometry.
export function moccamasterNotes(mode: MoccamasterMode) {
  return methodSteps('moccamaster', 30, 501, { bloom: 35, moccamasterMode: mode }).map(step => step.note)
}

export function moccamasterModeForPlan(steps: readonly BrewStep[], waterG: number): MoccamasterMode | undefined {
  const [setup, second, third, fourth] = steps
  const matches = (mode: MoccamasterMode) => {
    const notes = moccamasterNotes(mode)
    return steps.length === notes.length && steps.every((step, index) => typeof step.note === 'string' && step.note.trim() === notes[index])
  }
  if (setup?.pourTo !== 0) return
  if (matches('standard') && second.pourTo > 0 && second.pourTo === third.pourTo) return 'standard'
  if (matches('manual-prewet') && second.pourTo > 0 && second.pourTo < Math.min(third.pourTo, waterG) && third.pourTo === fourth.pourTo) return 'manual-prewet'
}

/** Independent water edit: preserve the manual wetting amount and all durations.
 * Only recognized generated layouts have a known tank/final geometry. */
export function resizeMoccamasterWater(steps: readonly BrewStep[], fromWater: number, toWater: number): BrewStep[] | undefined {
  const mode = moccamasterModeForPlan(steps, fromWater)
  if (!mode || steps.at(-1)?.pourTo !== fromWater || !Number.isFinite(toWater) || toWater <= 0 ||
      (mode === 'manual-prewet' && steps[1].pourTo >= toWater)) return
  return steps.map((step, index) => index >= (mode === 'standard' ? 1 : 2)
    ? { ...step, pourTo: toWater } : { ...step })
}
