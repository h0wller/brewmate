import { readSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { compare } from '../harness-bench/compare.mjs';

const metrics = ['elapsedMs','inputTokens','outputTokens','toolCalls','reviewRounds','ownerInterventions'];
const identityKeys = ['issue','pairId','variant','position','planSha','variantSha','taskSha','model','environmentSha','tokenLimit','wallMs','outcome','criticalRegression','evidenceSha'];
const exact = (x, keys) => x !== null && typeof x === 'object' && !Array.isArray(x) && Object.keys(x).length === keys.length && keys.every(k => Object.hasOwn(x,k));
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
  try { console.log(JSON.stringify(convert(JSON.parse(readInput())))); }
  catch { console.log(JSON.stringify({status:'ERROR',reason:'INVALID_INPUT_OR_RUN'})); process.exitCode=2; }
}
