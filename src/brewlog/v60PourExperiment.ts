import type { BrewStep } from '../types'
import { hasReadableSteps, type RepeatPlan } from './repeatPlan'

export type PourExperimentDirection = 'more' | 'fewer'

export interface PlannedWaterWindow {
  startS: number
  endS: number
  fromG: number
  toG: number
  note?: string
}

export interface PourPlanPreview {
  totalDurationS: number
  /** Count of positive cumulative water-target changes, not actual pour events. */
  positiveWaterSteps: number
  windows: PlannedWaterWindow[]
}

type Refusal = 'unsupported-method' | 'invalid-plan' | 'ambiguous-instructions' | 'not-enough-eligible-steps'
export type PourExperiment<T extends RepeatPlan = RepeatPlan> =
  | { kind: 'experiment'; direction: PourExperimentDirection; plan: T; before: PourPlanPreview; after: PourPlanPreview; explanation: string }
  | { kind: 'unavailable'; reason: Refusal; message: string }

const refusal = (reason: Refusal, message: string): PourExperiment<never> =>
  ({ kind: 'unavailable', reason, message })

/** Deliberately conservative product constraints, NOT physical or sensory norms. */
const MIN_WINDOW_S = 10
const MIN_INCREMENT_G = 10
const POUR_NOTE = 'Влить воду до целевого веса'
const FINAL_NOTE = 'долить воду и дождаться окончания пролива'
const PLAIN_POUR = new Set(['', 'вливание', 'долить', 'первое вливание', 'второе вливание', POUR_NOTE.toLowerCase()])
const FIRST_ADDITION = new Set([...PLAIN_POUR, 'блюм', 'блюминг', 'предсмачивание'])
const HOLD = new Set(['', 'пауза', 'ожидание', 'подождать', 'дождаться окончания пролива', 'дождаться стекания', 'стекание', 'слив'])
const ORDINAL = new Set(['первое вливание', 'второе вливание'])
const STEP_FIELDS = new Set(['duration', 'pourTo', 'note', 'valve'])

const noteKey = (step: BrewStep) => (step.note ?? '').trim().toLowerCase()

function preview(steps: BrewStep[]): PourPlanPreview {
  let startS = 0
  let fromG = 0
  let positiveWaterSteps = 0
  const windows = steps.map(({ duration, pourTo, note }) => {
    const window: PlannedWaterWindow = { startS, endS: startS + duration, fromG, toG: pourTo, note }
    if (pourTo > fromG) positiveWaterSteps++
    startS += duration
    fromG = pourTo
    return window
  })
  return { totalDurationS: startS, positiveWaterSteps, windows }
}

/**
 * Builds a preview only, after the user's explicit choice to try a different
 * planned segmentation. It does not infer a pour, drawdown or extraction from
 * a timer window; it does not save, change the grinder or promise any taste.
 * The caller must create a separate trial only after showing/accepting it.
 */
export function proposeV60PourExperiment<T extends RepeatPlan>(
  plan: T,
  direction: PourExperimentDirection,
): PourExperiment<T> {
  if (plan.method !== 'v60') return refusal('unsupported-method', 'Изменение числа целевых вливаний пока доступно только для V60.')
  const invalid = () => refusal('invalid-plan', 'Нужен полный план V60 с возрастающими целями воды и корректным временем. Проверь его вручную.')
  if (!Number.isFinite(plan.doseG) || plan.doseG <= 0 ||
      !Number.isFinite(plan.waterG) || plan.waterG <= 0 || plan.waterG > Number.MAX_SAFE_INTEGER ||
      !Number.isFinite(plan.tempC) || plan.tempC < 0 ||
      typeof plan.title !== 'string' || !plan.title.trim() ||
      !hasReadableSteps(plan.steps) || !plan.steps.length) return invalid()
  let previousG = 0
  let totalS = 0
  for (const step of plan.steps) {
    totalS += step.duration
    if (!Number.isSafeInteger(step.duration) || step.duration <= 0 || !Number.isSafeInteger(totalS) ||
        step.pourTo < previousG || step.pourTo > plan.waterG || step.valve !== undefined) return invalid()
    previousG = step.pourTo
  }
  if (previousG !== plan.waterG || (direction !== 'more' && direction !== 'fewer')) return invalid()

  const before = preview(plan.steps)
  const increments = before.windows.map(w => w.toG - w.fromG)
  const firstPositive = increments.findIndex(g => g > 0)
  const lastPositive = increments.findLastIndex(g => g > 0)
  // Untouched first addition is not inferred to be a physical bloom. Unknown
  // free-form instructions may refer to later windows, so ask the user to edit.
  if (plan.steps.some((step, index) => {
    const key = noteKey(step)
    return Object.keys(step).some(k => !STEP_FIELDS.has(k)) ||
      (increments[index] === 0 ? !HOLD.has(key) :
        index === firstPositive ? !FIRST_ADDITION.has(key) :
        !PLAIN_POUR.has(key) && !(index === lastPositive && key === FINAL_NOTE))
  })) return refusal('ambiguous-instructions', 'В плане есть особые инструкции. Не меняю их автоматически: раздели или объедини вливания вручную.')

  // Clone steps; no references to the original mutable step objects are shared.
  const steps = plan.steps.map(step => ({ ...step }))
  const laterOrdinal = (i: number) => plan.steps.slice(i + 1).some(step => ORDINAL.has(noteKey(step)))
  const ordinary = (i: number) => i > firstPositive && increments[i] > 0 && PLAIN_POUR.has(noteKey(plan.steps[i]!))
  const meaningful = (i: number) => increments[i] >= MIN_INCREMENT_G && steps[i]!.duration >= MIN_WINDOW_S

  let changed = false
  if (direction === 'more') {
    // Split the latest eligible ordinary addition; don't split an instruction
    // combining final water with a drain/wait, or relabel later ordinal notes.
    for (let i = lastPositive; i > firstPositive; i--) {
      if (!ordinary(i) || laterOrdinal(i)) continue
      const step = steps[i]!
      const start = before.windows[i]!.fromG
      const halfway = Math.round(start + increments[i]! / 2)
      const seconds = Math.floor(step.duration / 2)
      if (halfway - start < MIN_INCREMENT_G || step.pourTo - halfway < MIN_INCREMENT_G ||
          seconds < MIN_WINDOW_S || step.duration - seconds < MIN_WINDOW_S) continue
      steps.splice(i, 1,
        { duration: seconds, pourTo: halfway, note: POUR_NOTE },
        { duration: step.duration - seconds, pourTo: step.pourTo, note: POUR_NOTE },
      )
      changed = true
      break
    }
  } else {
    // Combine adjacent eligible additions only. A recognized terminal command
    // can be retained verbatim on the combined final window; separate holds
    // are never absorbed and unrecognized instructions are rejected above.
    for (let i = lastPositive - 1; i > firstPositive; i--) {
      const j = i + 1
      const next = steps[j]!
      const final = j === lastPositive && noteKey(next) === FINAL_NOTE
      if (!ordinary(i) || (!ordinary(j) && !final) || !meaningful(i) ||
          !meaningful(j) || laterOrdinal(j)) continue
      steps.splice(i, 2, {
        duration: steps[i]!.duration + next.duration,
        pourTo: next.pourTo,
        note: final ? next.note : POUR_NOTE,
      })
      changed = true
      break
    }
  }
  if (!changed) return refusal('not-enough-eligible-steps',
    'Нет подходящих соседних или делимых окон после первого вливания. Для автоматической пробы оставляю не менее 10 г и 10 с на новое окно; это правило интерфейса, не норма заваривания. Можно настроить план вручную.')

  const after = preview(steps)
  return {
    kind: 'experiment', direction, plan: { ...plan, steps }, before, after,
    explanation: 'Проба меняет только разделение целевых вливаний; доза, общая вода, температура, помол и общее время плана те же. Это не измеренные длительность пролива или число фактических вливаний и не обещание вкуса.',
  }
}
