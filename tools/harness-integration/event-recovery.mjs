import { createHash } from 'node:crypto';
import { exact, validateAssignment } from '../harness-v2/run-binding.mjs';
import { analyze } from '../harness-loop/detect.mjs';

const MAX_EVENTS = 256;
const evidence = 'SUPPLIED_NOT_ATTESTED';
const digest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const bindingKeys = ['runId', 'assignmentSha', 'sessionId'];
const eventKeys = ['seq', 'state', 'action', 'kind', 'outcome'];
const invalid = () => { throw new Error('INVALID_EVENT_RECOVERY'); };
const requireValid = condition => { if (!condition) invalid(); };
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// Synthetic, supplied snapshots only: no runtime adapter or source attestation.
// A complete ordered sequence is never inferred from the last observed event.
export function reconcileEvents(input) {
  requireValid(exact(input, ['version', 'assignment', 'approvedAssignmentSha', 'sessionId', 'observed', 'recovered', 'seal']) && input.version === 1 && digest(input.sessionId));
  const { assignment, approvedAssignmentSha, sessionId, observed, recovered, seal } = input;
  try { validateAssignment(assignment, approvedAssignmentSha); } catch { invalid(); }
  requireValid(Array.isArray(observed) && Array.isArray(recovered) && observed.length + recovered.length <= MAX_EVENTS * 2);
  const binding = { runId: assignment.runId, assignmentSha: approvedAssignmentSha, sessionId };
  const bound = value => bindingKeys.every(key => value[key] === binding[key]);
  if (seal !== null) {
    requireValid(exact(seal, ['version', ...bindingKeys, 'finalSeq', 'eventsSha']) && seal.version === 1 && bound(seal) && Number.isSafeInteger(seal.finalSeq) && seal.finalSeq >= 0 && seal.finalSeq <= MAX_EVENTS && digest(seal.eventsSha));
  }
  const validate = row => {
    requireValid(exact(row, [...bindingKeys, 'event']) && bound(row) && exact(row.event, eventKeys) && Number.isSafeInteger(row.event.seq) && row.event.seq <= MAX_EVENTS);
    // Use the existing detector's event validation, not a second schema.
    try { analyze([row.event]); } catch { invalid(); }
    return Object.fromEntries(eventKeys.map(key => [key, row.event[key]]));
  };
  // Validate both entire snapshots before returning any result; reject sparse arrays.
  const primary = Array.from(observed, validate);
  const replay = Array.from(recovered, validate);
  const unique = new Map();
  const conflicts = new Set();
  let replayedEvents = 0;
  let recoveredEvents = 0;
  for (const [source, events] of [['observed', primary], ['recovered', replay]]) {
    for (const event of events) {
      const existing = unique.get(event.seq);
      if (existing) {
        if (JSON.stringify(existing) !== JSON.stringify(event)) conflicts.add(event.seq);
        else replayedEvents++;
      } else {
        unique.set(event.seq, event);
        if (source === 'recovered') recoveredEvents++;
      }
    }
  }
  const conflict = (reason, extra = {}) => ({ status: 'CONFLICT', reason, ...extra, evidence });
  if (conflicts.size) return conflict('SEQ_CONFLICT', { seq: Math.min(...conflicts) });
  const maxSeq = Math.max(0, ...unique.keys());
  if (seal !== null && maxSeq > seal.finalSeq) return conflict('SEQ_AFTER_SEAL');
  const last = seal === null ? maxSeq : seal.finalSeq;
  const missingSeqs = Array.from({ length: last }, (_, index) => index + 1).filter(seq => !unique.has(seq));
  const counts = { uniqueEvents: unique.size, replayedEvents, recoveredEvents, evidence };
  if (seal === null) return { status: 'UNSEALED', missingSeqs, ...counts };
  if (missingSeqs.length) return { status: 'INCOMPLETE', missingSeqs, ...counts };
  const ordered = Array.from({ length: last }, (_, index) => unique.get(index + 1));
  if (sha(ordered) !== seal.eventsSha) return conflict('SEAL_DIGEST_MISMATCH');
  return { status: 'COMPLETE', ...counts, advisory: analyze(ordered) };
}
