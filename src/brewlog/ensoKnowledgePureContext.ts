/** Read-only projection of an explicit event on the current recorded cup.
 * Not a trusted comparison witness, physical measurement or recipe action. */
import type { BrewLog } from '../types';
import { hasMoccamasterWaterSelection } from './provenance';
import { supportsCupWater, supportsWaterPlan, waterSnapshot } from '../water/profiles';
import { stableJson } from '../sync/merge';
import { analyzeBrewEvidence, type BrewOperatorObservation } from './brewEvidence';
import { assessTasteTiming, type TasteImprove } from './cupDecision';
import { repeatPlanFromLog } from './repeatPlan';
import { hasUserReportedBrewLogField } from './provenance';
import { evaluateEnsoKnowledge, type KnowledgeDecision, type KnowledgeGoal, type KnowledgeMethod, type KnowledgeRequest } from './ensoKnowledgePure';
export interface EnsoCupEventContext {
    readonly logId: string;
    readonly createdAt: number;
    readonly startedAt: number;
    readonly method: string;
    readonly updatedAt?: number;
}
export type EnsoExplicitGoal = {
    readonly kind: 'selected-existing-goal';
    readonly value: TasteImprove;
} | {
    readonly kind: 'explicit-sensory-goal';
    readonly value: KnowledgeGoal;
};
export type EnsoCupKnowledgeIntent = {
    readonly task: 'goal';
    readonly context: EnsoCupEventContext;
    readonly selection?: EnsoExplicitGoal;
} | {
    readonly task: 'descriptor';
    readonly context: EnsoCupEventContext;
    readonly origin?: 'user_report' | 'coffee_label' | 'culinary_association' | 'unknown';
} | {
    readonly task: 'water';
    readonly context: EnsoCupEventContext;
    readonly purpose: 'educational' | 'candidate';
    readonly selection?: EnsoExplicitGoal;
} | {
    readonly task: 'compare';
    readonly context: EnsoCupEventContext;
    readonly optedIn: 'explicit' | 'skip';
};
export interface EnsoBoundOperatorObservation {
    readonly context: EnsoCupEventContext;
    readonly observation: BrewOperatorObservation;
}
interface RecordedAxes {
    readonly basis: 'mg/L_as_CaCO3' | 'mg/kg_as_CaCO3';
    readonly gh: number | null;
    readonly alkalinity: number | null;
    /** Stored profile value, not sensor TDS, GH or alkalinity. */
    readonly profileTds: number | null;
}
export type EnsoCupWaterContext = {
    readonly kind: 'recorded-actual-selection';
    readonly profile: 'label-only' | 'listed-values' | 'calculated-mix';
    readonly recorded: RecordedAxes;
    readonly measurement: 'unknown';
    readonly planRelation: 'same-record' | 'different-record' | 'absent' | 'invalid-plan';
} | {
    readonly kind: 'missing-actual' | 'planned-only' | 'tds-category-only' | 'unsupported-actual-record' | 'unreadable-actual-record';
    readonly measurement: 'unknown';
};
interface ProjectionEvidence {
    readonly water: EnsoCupWaterContext;
    readonly goal: 'explicit-supported' | 'explicit-unsupported' | 'missing';
    readonly taste: 'user-reported-record' | 'unverified-record' | 'absent';
    readonly observation: 'absent' | 'empty' | 'operator-reported';
    readonly reportedObservation: Readonly<BrewOperatorObservation>;
    readonly existingTimingQuestion: 'finish' | 'flow' | null;
}
export type EnsoCupKnowledgeResult = {
    readonly kind: 'advisory';
    readonly request: Readonly<KnowledgeRequest>;
    readonly decision: KnowledgeDecision;
    readonly evidence: ProjectionEvidence;
} | {
    readonly kind: 'deferred';
    readonly reason: 'no-explicit-intent' | 'stale-cup-context' | 'stale-observation-context' | 'existing-timing-question' | 'execution-not-confirmed' | 'invalid-context';
};
const methods = ['v60', 'hario-switch', 'moccamaster', 'espresso'] as const;
const knownGoals = ['soft_ambiguous', 'less_strength', 'less_bitterness', 'less_dryness', 'unpleasant_acidity', 'pleasant_acidity', 'unknown'] as const;
const timestamp = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
const present = (v: unknown) => v !== undefined && v !== null;
function methodFor(log: BrewLog): KnowledgeMethod { return methods.find(m => m === log.method) ?? 'unknown'; }
function matchesContext(log: BrewLog, scope: EnsoCupEventContext) {
    return scope.logId === log.id && scope.createdAt === log.createdAt && scope.startedAt === log.startedAt && scope.method === log.method && scope.updatedAt === log.updatedAt;
}
function validLogIdentity(log: BrewLog) {
    return typeof log.id === 'string' && !!log.id.trim() && typeof log.method === 'string' && !!log.method.trim() && timestamp(log.createdAt) && timestamp(log.startedAt) && log.startedAt <= log.createdAt && (log.updatedAt === undefined || timestamp(log.updatedAt));
}
function goalFor(selection: EnsoExplicitGoal | undefined): {
    value: KnowledgeGoal;
    status: ProjectionEvidence['goal'];
} {
    if (!selection)
        return { value: 'unknown', status: 'missing' };
    if (selection.kind === 'explicit-sensory-goal' && knownGoals.includes(selection.value))
        return { value: selection.value, status: selection.value === 'unknown' ? 'missing' : 'explicit-supported' };
    if (selection.kind === 'selected-existing-goal') {
        const value = selection.value === 'too-strong' ? 'less_strength' : selection.value === 'bitter' ? 'less_bitterness' : selection.value === 'astringent' ? 'less_dryness' : undefined;
        // 'sour' is “мягче кислотность”, not evidence of unpleasant acidity.
        return value ? { value, status: 'explicit-supported' } : { value: 'unknown', status: 'explicit-unsupported' };
    }
    return { value: 'unknown', status: 'explicit-unsupported' };
}
function losslessWater(raw: unknown) { const v = waterSnapshot(raw); return v && stableJson(raw) === stableJson(v) ? v : undefined; }
function waterFor(log: BrewLog): EnsoCupWaterContext {
    const actual = log.waterSnapshot;
    // An unsupported imported actual field never establishes actual selection.
    if (present(actual) && (!supportsCupWater(log.method) || (log.method === 'moccamaster' && !hasMoccamasterWaterSelection(log))))
        return { kind: 'unsupported-actual-record', measurement: 'unknown' };
    if (!present(actual)) {
        if (supportsWaterPlan(log.method) && present(log.waterPlan))
            return { kind: 'planned-only', measurement: 'unknown' };
        if (present(log.waterTdsBand))
            return { kind: 'tds-category-only', measurement: 'unknown' };
        return { kind: 'missing-actual', measurement: 'unknown' };
    }
    const snapshot = losslessWater(actual);
    if (!snapshot)
        return { kind: 'unreadable-actual-record', measurement: 'unknown' };
    const plan = present(log.waterPlan) ? losslessWater(log.waterPlan) : undefined;
    const relation = !present(log.waterPlan) ? 'absent' : !plan ? 'invalid-plan' : stableJson(plan) === stableJson(snapshot) ? 'same-record' : 'different-record';
    const mass = snapshot.unit === 'mass', gh = (mass ? snapshot.ghMgKg : snapshot.gh) ?? null, alkalinity = (mass ? snapshot.alkalinityMgKg : snapshot.alkalinity) ?? null, profileTds = mass ? null : snapshot.tds ?? null;
    const profile = snapshot.mix || snapshot.massMix ? 'calculated-mix' : gh !== null || alkalinity !== null || profileTds !== null ? 'listed-values' : 'label-only';
    return { kind: 'recorded-actual-selection', profile, measurement: 'unknown', planRelation: relation, recorded: { basis: mass ? 'mg/kg_as_CaCO3' : 'mg/L_as_CaCO3', gh, alkalinity, profileTds } };
}
function operatorReport(input: EnsoBoundOperatorObservation | undefined): BrewOperatorObservation | undefined {
    if (!input)
        return {};
    const raw = input.observation;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Reflect.ownKeys(raw).some(k => typeof k !== 'string' || !['finish', 'flow', 'pourCount', 'pouringDurationS'].includes(k)))
        return;
    const { finish, flow, pourCount, pouringDurationS } = raw;
    if (finish !== undefined && !['with-timer', 'timer-left-running', 'unknown'].includes(finish) || flow !== undefined && !['slow', 'normal', 'fast', 'unknown'].includes(flow) || pourCount !== undefined && (!Number.isSafeInteger(pourCount) || pourCount <= 0) || pouringDurationS !== undefined && (!Number.isFinite(pouringDurationS) || pouringDurationS <= 0))
        return;
    return { ...(finish === undefined ? {} : { finish }), ...(flow === undefined ? {} : { flow }), ...(pourCount === undefined ? {} : { pourCount }), ...(pouringDurationS === undefined ? {} : { pouringDurationS }) };
}
/** Caller deliberately requests one topic for one cup. No reads or writes. */
export function projectEnsoCupKnowledge(log: BrewLog, intent?: EnsoCupKnowledgeIntent, boundObservation?: EnsoBoundOperatorObservation): EnsoCupKnowledgeResult {
    try {
        if (!intent)
            return { kind: 'deferred', reason: 'no-explicit-intent' };
        if (!validLogIdentity(log))
            return { kind: 'deferred', reason: 'invalid-context' };
        if (!matchesContext(log, intent.context))
            return { kind: 'deferred', reason: 'stale-cup-context' };
        if (boundObservation && !matchesContext(log, boundObservation.context))
            return { kind: 'deferred', reason: 'stale-observation-context' };
        const observation = operatorReport(boundObservation);
        if (!observation)
            return { kind: 'deferred', reason: 'invalid-context' };
        const goal = goalFor(intent.task === 'goal' || intent.task === 'water' ? intent.selection : undefined), water = waterFor(log);
        // Existing question algorithm, not another timer/contact diagnosis.
        const analysis = analyzeBrewEvidence(log, { observation });
        const existing = analysis.question?.kind ?? null;
        const competes = intent.task === 'goal' && goal.value === 'soft_ambiguous' || intent.task === 'water' && intent.purpose === 'candidate';
        if (competes && existing)
            return { kind: 'deferred', reason: 'existing-timing-question' };
        if (intent.task === 'water' && intent.purpose === 'candidate') {
            const plan = repeatPlanFromLog(log);
            // Ordinary recorded timing is necessary, never sufficient actual evidence.
            // Existing R2 early/late/unknown and explicit operator execution take priority.
            if (!plan || assessTasteTiming(log, plan, analysis.timer).kind !== 'ordinary' || observation.finish !== 'with-timer' || observation.flow !== 'normal')
                return { kind: 'deferred', reason: 'execution-not-confirmed' };
        }
        const method = methodFor(log);
        let request: KnowledgeRequest;
        switch (intent.task) {
            case 'goal':
                request = { task: 'goal', method, goal: goal.value };
                break;
            case 'descriptor':
                if (!intent.origin)
                    return { kind: 'deferred', reason: 'no-explicit-intent' };
                request = { task: 'descriptor', method, descriptorOrigin: intent.origin };
                break;
            case 'water':
                // Profile snapshots have no per-axis measured provenance or OEM safety
                // verification. No measured_both, baselineKH/candidateKH, verified
                // equipment, bufferContext or planned_single_water_change is projected.
                request = { task: 'water', method, goal: goal.value, waterRequestKind: intent.purpose, waterTrialIntent: intent.purpose === 'candidate' ? 'explicit' : 'unknown', equipment: 'unknown', waterEvidence: water.kind === 'recorded-actual-selection' ? 'profile_only' : water.kind === 'unreadable-actual-record' || water.kind === 'unsupported-actual-record' ? 'conflicting' : 'missing' };
                break;
            case 'compare':
                request = { task: 'compare', method, comparisonOptIn: intent.optedIn, comparisonContext: 'unknown' };
                break;
            default: return { kind: 'deferred', reason: 'invalid-context' };
        }
        const result = evaluateEnsoKnowledge(request);
        if (result.kind !== 'decision' || result.decision.variable !== null || ['ask_verdict', 'describe_user_verdict', 'offer_water_profile_test'].includes(result.decision.action))
            return { kind: 'deferred', reason: 'invalid-context' };
        return { kind: 'advisory', request, decision: result.decision, evidence: { water, goal: goal.status, taste: log.taste === undefined ? 'absent' : hasUserReportedBrewLogField(log, 'taste') ? 'user-reported-record' : 'unverified-record', observation: !boundObservation ? 'absent' : Object.keys(observation).length ? 'operator-reported' : 'empty', reportedObservation: observation, existingTimingQuestion: existing } };
    }
    catch {
        return { kind: 'deferred', reason: 'invalid-context' };
    }
}
