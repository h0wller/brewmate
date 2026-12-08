import { readSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { compare } from '../harness-bench/compare.mjs';
import { validateAssignment, runFields, timestamp, exact } from '../harness-v2/run-binding.mjs';

const metrics = ['elapsedMs','inputTokens','outputTokens','toolCalls','reviewRounds','ownerInterventions'];
const identityKeys = ['issue','pairId','variant','position','planSha','variantSha','taskSha','model','environmentSha','tokenLimit','wallMs','outcome','criticalRegression','evidenceSha'];
const requireValid = ok => { if (!ok) throw new Error('INVALID_INPUT_OR_RUN'); };
export function convert(input) {
  requireValid(exact(input,['plan','approvedDigest','metric','identity']));
  const { plan, approvedDigest, metric, identity } = input;
  requireValid(exact(metric,['version','type','recordedAt','issue','reportedStatus',...metrics]) && exact(identity,identityKeys));
  requireValid(metric.version === 1 && metric.type === 'metric' && Number.isSafeInteger(metric.issue) && metric.issue > 0 && metric.issue === identity.issue && ['DONE','PARTIAL','BLOCKED','PROPOSAL'].includes(metric.reportedStatus));
  requireValid(typeof metric.recordedAt === 'string' && Number.isFinite(Date.parse(metric.recordedAt)) && new Date(metric.recordedAt).toISOString() === metric.recordedAt);
  const row = Object.fromEntries(identityKeys.filter(k=>k !== 'issue').map(k=>[k,identity[k]]));
  for (const k of metrics) row[k] = metric[k];
  // Reuse the benchmark's authoritative validation, never interpret its incomplete one-row report as a verdict.
  compare(plan,[row],approvedDigest);
  return row;
}
export function convertBound(input) {
  requireValid(exact(input, ['plan', 'approvedDigest', 'assignment', 'approvedAssignmentSha', 'metric', 'identity']));
  const { plan, approvedDigest, approvedAssignmentSha, metric, identity } = input;
  const a = validateAssignment(input.assignment, approvedAssignmentSha);
  requireValid(exact(metric, ['version', 'type', 'recordedAt', 'issue', 'reportedStatus', 'runId', 'assignmentSha', ...metrics]) && exact(identity, ['runId', 'assignmentSha', 'finishedAt', 'outcome', 'criticalRegression', 'evidenceSha']));
  requireValid(metric.version === 2 && metric.type === 'metric' && metric.issue === a.issue && ['DONE', 'PARTIAL', 'BLOCKED', 'PROPOSAL'].includes(metric.reportedStatus));
  requireValid(metric.runId === a.runId && identity.runId === a.runId && metric.assignmentSha === approvedAssignmentSha && identity.assignmentSha === approvedAssignmentSha);
  requireValid(timestamp(metric.recordedAt) && timestamp(identity.finishedAt) && Date.parse(a.startedAt) <= Date.parse(metric.recordedAt) && Date.parse(metric.recordedAt) <= Date.parse(identity.finishedAt));
  const row = Object.fromEntries(runFields.map(k => [k, a[k]]));
  for (const k of metrics) row[k] = metric[k];
  for (const k of ['outcome', 'criticalRegression', 'evidenceSha']) row[k] = identity[k];
  compare(plan, [row], approvedDigest);
  return { version: 2, type: 'bound-run', runId: a.runId, assignmentSha: approvedAssignmentSha, recordedAt: metric.recordedAt, row, evidence: 'SUPPLIED_NOT_ATTESTED' };
}
function readInput() {
  const bytes = Buffer.alloc(1024*1024+1); let used=0;
  while (used < bytes.length) {
    const n = readSync(0,bytes,used,bytes.length-used,null);
    if (!n) return new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,used));
    used += n;
  }
  throw new Error('INVALID_INPUT_OR_RUN');
}
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    const args = process.argv.slice(2);
    requireValid(args.length === 0 || (args.length === 1 && args[0] === 'bound'));
    const input = JSON.parse(readInput());
    console.log(JSON.stringify(args.length ? convertBound(input) : convert(input)));
  }
  catch { console.log(JSON.stringify({status:'ERROR',reason:'INVALID_INPUT_OR_RUN'})); process.exitCode=2; }
}
