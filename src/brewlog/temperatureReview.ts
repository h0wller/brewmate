import type { BrewLog, Grind } from '../types'
import { migrateGrind, sameGrinderProfile } from '../grinders/grind'
import { loadProfile } from '../grinders/profile'
import { stableJson } from '../sync/merge'
import { readBrewObservation, type BrewObservationRead } from './brewObservation'
import { analyzeBrewEvidence, type BrewOperatorObservation } from './brewEvidence'
import { assessTasteTiming, canOpenGuidedTrial, decisionKey, readDecision, sourceKey, trialSource, type TasteImprove } from './cupDecision'
import { repeatPlanFromLog } from './repeatPlan'
import { triedCups } from './triedTrials'
import { sameWaterRecord } from './waterTrial'

// A two-part link records identity, not intent or a taste verdict. Only the
// brewer can confirm the previous goal, execution and comparative result.
// A confirmation belongs to this exact witness, not merely the route id.
type ReviewIO = {read:(key:string)=>string|null;grinder:()=>Grind['grinder'];observation:(log:BrewLog)=>BrewObservationRead}
const defaultIO: ReviewIO = {read:key=>localStorage.getItem(key),grinder:()=>loadProfile().grinder,observation:readBrewObservation}
export function temperatureReview(log: BrewLog, history: BrewLog[], goal: TasteImprove,
  observation: BrewOperatorObservation, confirmedWitness?: string, io: ReviewIO = defaultIO) {
  return reviewTemperature(log,history,goal,observation,confirmedWitness,io,'bitter')
}
/** Explicit protected dry validation only; the public guidance review remains bitter-only. */
export function dryTemperatureReview(log: BrewLog, history: BrewLog[], observation: BrewOperatorObservation, io: ReviewIO) {
  return reviewTemperature(log,history,'astringent',observation,undefined,io,'astringent')
}
/** Transient sweetness comparison: the same protected exact pair, nothing is stored. */
export function sweetnessTemperatureReview(log: BrewLog, history: BrewLog[], observation: BrewOperatorObservation) {
  return reviewTemperature(log,history,'low-sweetness',observation,undefined,defaultIO,'low-sweetness')
}
function reviewTemperature(log: BrewLog, history: BrewLog[], goal: TasteImprove,
  observation: BrewOperatorObservation, confirmedWitness: string|undefined, io: ReviewIO,
  expectedGoal: 'bitter'|'astringent'|'low-sweetness') {
  if (log.method !== 'v60' || !log.recipeId) return
  const unavailable = { kind: 'unavailable' } as const
  try {
    const link = io.read(sourceKey(log.recipeId))
    if (link === null) return
    const source = trialSource(log, history, io.read)
    if (!source) return unavailable
    if (io.read(sourceKey(log.recipeId)) === JSON.stringify([source.id, source.createdAt, 'repeat']) || source.tempC === log.tempC) return
    if (goal !== expectedGoal) return { kind: 'other' } as const
    const children = history.filter(cup => cup.id === log.id)
    const sources = history.filter(cup => cup.id === source.id)
    const child = children[0]
    if (children.length !== 1 || sources.length !== 1 || !child ||
        child.createdAt !== log.createdAt || child.startedAt !== log.startedAt ||
        stableJson(migrateGrind(child)) !== stableJson(log)) return unavailable
    const before = repeatPlanFromLog(source)
    const after = repeatPlanFromLog(child)
    const sourceDecision = readDecision(source,io.read), childDecision = readDecision(child,io.read)
    // Bitter and dry trials go one degree down; a sweetness question has no preset direction.
    const step = source.tempC - child.tempC
    if (!before || !after || (expectedGoal === 'low-sweetness' ? Math.abs(step) !== 1 : step !== 1) || source.createdAt > child.startedAt ||
        source.recipeId === child.recipeId || source.waterTrialTarget || child.waterTrialTarget ||
        !sameGrinderProfile(child.grind?.grinder, io.grinder()) ||
        !sameWaterRecord(child.waterPlan, child.waterSnapshot) ||
        !canOpenGuidedTrial(sourceDecision) || !canOpenGuidedTrial(childDecision) ||
        assessTasteTiming(source, before).kind !== 'ordinary' || assessTasteTiming(child, after).kind !== 'ordinary') return unavailable
    // Restore only the temperature in memory. The existing series check
    // verifies provenance, lot, actual water, grinder and all other plan fields.
    const matches = triedCups({ ...after, tempC: before.tempC }, child, history, io.read)
    if (!matches.some(cup => cup.id === source.id && cup.createdAt === source.createdAt && cup.startedAt === source.startedAt)) return unavailable
    const prior = io.observation(source)
    const current = io.observation(child)
    if (prior.kind === 'unavailable' || current.kind === 'unavailable') return unavailable
    const answers = prior.kind === 'saved' ? prior.record.answers : null
    if (analyzeBrewEvidence(child, { observation }).pourCountMismatch ||
        (answers && analyzeBrewEvidence(source, { observation: answers }).pourCountMismatch)) return unavailable
    if (observation.flow === undefined) return { kind: 'flow' } as const
    if (observation.flow !== 'normal' || (observation.finish && observation.finish !== 'with-timer') ||
        (answers?.flow && answers.flow !== 'normal') || (answers?.finish && answers.finish !== 'with-timer') ||
        (answers?.pourCount !== undefined && observation.pourCount !== undefined && answers.pourCount !== observation.pourCount) ||
        (answers?.pouringDurationS !== undefined && observation.pouringDurationS !== undefined && answers.pouringDurationS !== observation.pouringDurationS)) return unavailable
    // Missing prior observations aren't evidence. A compatible stored report
    // also doesn't establish the old goal, so always require an explicit yes.
    const witness = stableJson([source, child, link, before, after, goal, prior.raw, current.raw, observation,
      io.read(decisionKey(source)), io.read(decisionKey(child))])
    return { kind: confirmedWitness === witness ? 'compare' as const : 'confirm' as const, source, witness }
  } catch { return unavailable }
}
