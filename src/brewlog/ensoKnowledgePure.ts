/** Offline only; no storage or app wiring. No accepted trust flag or projection yet. */
import { evaluateUnprojectedRuntimeKnowledge } from '../../experiments/enso-knowledge/knowledgeCore';
import type { KnowledgeDecision, KnowledgeRequest } from '../../experiments/enso-knowledge/knowledgeCore';
export type { KnowledgeDecision, KnowledgeGoal, KnowledgeMethod, KnowledgeRequest, KnowledgeVerdict } from '../../experiments/enso-knowledge/knowledgeCore';
export type EnsoKnowledgeResult = {
    readonly kind: 'decision';
    readonly decision: KnowledgeDecision;
} | {
    readonly kind: 'unavailable';
    readonly reason: 'invalid_request';
};
/** Decoded data only; never parse raw JSON here. A future textual adapter must
 * validate duplicate keys and numeric fidelity on its original bytes first. */
export function evaluateEnsoKnowledge(request: KnowledgeRequest): EnsoKnowledgeResult { try {
    return { kind: 'decision', decision: evaluateUnprojectedRuntimeKnowledge(request) };
}
catch {
    return { kind: 'unavailable', reason: 'invalid_request' };
} }
/** Future adapter contract NOT an accepted token or constructor. It must use
 * the fresh R2 review of the exact current pair/actual execution and validated
 * same goal, not a caller boolean. The current evaluator accepts no projection. */
export interface EnsoActualComparisonProjectionRequirements {
    readonly sourceAnchor: Readonly<{
        logId: string;
        createdAt: number;
        startedAt: number;
    }>;
    readonly childAnchor: Readonly<{
        logId: string;
        createdAt: number;
        startedAt: number;
    }>;
    readonly method: 'v60';
    readonly goal: 'less_bitterness';
    readonly currentR2Witness: string;
    readonly explicitSameGoalAndActualExecutionConfirmation: string;
}
