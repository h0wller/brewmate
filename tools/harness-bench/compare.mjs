import { createHash } from 'node:crypto';
import { closeSync, fstatSync, openSync, readSync, statSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const splits = ['tuning', 'holdout'];
const variants = ['baseline', 'candidate'];
const metrics = ['elapsedMs', 'inputTokens', 'outputTokens', 'toolCalls', 'reviewRounds', 'ownerInterventions'];
const sha = x => typeof x === 'string' && /^[0-9a-f]{40}$/.test(x);
const digest = x => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x);
const id = x => typeof x === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(x);
const natural = x => Number.isSafeInteger(x) && x >= 0;
const positive = x => natural(x) && x > 0;
const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const require = (ok, code) => { if (!ok) throw new Error(code); };
function canonical(x, depth = 0) {
  require(depth <= 16, 'PLAN_TOO_DEEP');
  if (Array.isArray(x)) return '[' + x.map(v => canonical(v, depth + 1)).join(',') + ']';
  if (object(x)) return '{' + Object.keys(x).sort().map(k => JSON.stringify(k) + ':' + canonical(x[k], depth + 1)).join(',') + '}';
  return JSON.stringify(x);
}
export function digestPlan(plan) {
  return createHash('sha256').update(canonical(plan)).digest('hex');
}
function exactKeys(x, keys) {
  return object(x) && Object.keys(x).length === keys.length && keys.every(k => Object.hasOwn(x, k));
}
function validatePlan(plan, expected) {
  require(digest(expected) && digestPlan(plan) === expected, 'PLAN_DIGEST_MISMATCH');
  require(exactKeys(plan, ['version', 'baselineSha', 'candidateSha', 'pairs']) && plan.version === 1 && sha(plan.baselineSha) && sha(plan.candidateSha) && plan.baselineSha !== plan.candidateSha && Array.isArray(plan.pairs), 'INVALID_PLAN');
  const byId = new Map(); const taskSplits = new Map(); const revisionSplits = new Map();
  for (const p of plan.pairs) {
    require(exactKeys(p, ['id', 'task', 'taskSha', 'split', 'model', 'environmentSha', 'tokenLimit', 'wallMs', 'order']) && id(p.id) && id(p.task) && sha(p.taskSha) && splits.includes(p.split) && id(p.model) && sha(p.environmentSha) && positive(p.tokenLimit) && positive(p.wallMs) && ['baseline-first','candidate-first'].includes(p.order), 'INVALID_PAIR');
    require(!byId.has(p.id), 'DUPLICATE_PAIR');
    require(!taskSplits.has(p.task) || taskSplits.get(p.task) === p.split, 'CROSS_SPLIT_TASK');
    require(!revisionSplits.has(p.taskSha) || revisionSplits.get(p.taskSha) === p.split, 'CROSS_SPLIT_REVISION');
    taskSplits.set(p.task,p.split); revisionSplits.set(p.taskSha,p.split); byId.set(p.id,p);
  }
  require(splits.every(s => plan.pairs.some(p => p.split === s)), 'MISSING_SPLIT');
  return byId;
}
function safeSum(values) {
  const sum = values.reduce((s,v) => s + BigInt(v), 0n);
  require(sum <= BigInt(Number.MAX_SAFE_INTEGER), 'METRIC_OVERFLOW');
  return Number(sum);
}
function reportSplit(pairs, records) {
  const joined = pairs.map(p => variants.map(v => records.get(p.id + ':' + v)));
  const observedRuns = joined.flat().filter(Boolean).length;
  const missingRuns = pairs.length * 2 - observedRuns;
  const [b,c] = variants.map((_,i) => joined.map(p => p[i]).filter(Boolean));
  const qualityLossPairs = joined.filter(([a,z]) => a?.outcome === 'accepted' && z && z.outcome !== 'accepted').length;
  const criticalCandidateRuns = c.filter(r => r.criticalRegression === true).length;
  const budgetFor = (rows) => ({
    exceeded: rows.filter(r => (r.elapsedMs !== null && r.elapsedMs > r.wallMs) || (r.inputTokens !== null && r.inputTokens > r.tokenLimit) || (r.outputTokens !== null && r.outputTokens > r.tokenLimit) || (r.inputTokens !== null && r.outputTokens !== null && BigInt(r.inputTokens) + BigInt(r.outputTokens) > BigInt(r.tokenLimit))).length,
    unknown: rows.filter(r => r.elapsedMs === null || r.inputTokens === null || r.outputTokens === null).length,
  });
  const bb = budgetFor(b), cb = budgetFor(c);
  const knownViolations = { qualityLossPairs, criticalCandidateRuns, baselineBudgetExceeded: bb.exceeded, candidateBudgetExceeded: cb.exceeded };
  const result = { expectedPairs: pairs.length, observedRuns, missingRuns, knownViolations, acceptance: null, qualityLossPairs: null, criticalCandidateRuns: null, budget: null, metrics: null };
  const knownStatus = qualityLossPairs || criticalCandidateRuns ? 'QUALITY_REGRESSION' : bb.exceeded || cb.exceeded ? 'BUDGET_EXCEEDED' : null;
  if (missingRuns) return { ...result, status: knownStatus ?? 'INCOMPLETE' };
  const acceptance = { baseline: b.filter(r => r.outcome === 'accepted').length, candidate: c.filter(r => r.outcome === 'accepted').length };
  const unknownCritical = joined.flat().some(r => r.criticalRegression === null);
  const budget = { baselineExceeded: bb.exceeded, candidateExceeded: cb.exceeded, baselineUnknown: bb.unknown, candidateUnknown: cb.unknown };
  const values = {};
  for (const m of metrics) {
    const coveredPairs = joined.filter(([a,z]) => a[m] !== null && z[m] !== null).length;
    const complete = coveredPairs === pairs.length;
    const baselineTotal = complete ? safeSum(b.map(r => r[m])) : null;
    const candidateTotal = complete ? safeSum(c.map(r => r[m])) : null;
    values[m] = { coveredPairs, baselineTotal, candidateTotal, delta: complete ? candidateTotal - baselineTotal : null, baselinePerAccepted: complete && acceptance.baseline ? baselineTotal / acceptance.baseline : null, candidatePerAccepted: complete && acceptance.candidate ? candidateTotal / acceptance.candidate : null };
  }
  return { ...result, status: knownStatus ?? (unknownCritical || bb.unknown || cb.unknown ? 'INCOMPLETE' : 'COMPLETE_NO_OBSERVED_REGRESSION'), acceptance, qualityLossPairs, criticalCandidateRuns, budget, metrics: values };
}
export function compare(plan, runs, expectedPlanSha) {
  const byId = validatePlan(plan, expectedPlanSha);
  require(Array.isArray(runs), 'INVALID_RUNS');
  const records = new Map();
  for (const r of runs) {
    require(object(r) && id(r.pairId) && variants.includes(r.variant) && ['accepted','failed','aborted'].includes(r.outcome) && [true,false,null].includes(r.criticalRegression) && sha(r.evidenceSha) && !(r.outcome === 'accepted' && r.criticalRegression === true), 'INVALID_RUN');
    require(!Object.keys(r).some(k => !['pairId','variant','position','planSha','variantSha','taskSha','model','environmentSha','tokenLimit','wallMs','outcome','criticalRegression','evidenceSha',...metrics].includes(k)), 'INVALID_RUN');
    const p = byId.get(r.pairId);
    require(p, 'UNPLANNED_RUN');
    require(r.planSha === expectedPlanSha && r.variantSha === plan[r.variant + 'Sha'] && r.position === (p.order === r.variant + '-first' ? 1 : 2) && ['taskSha','model','environmentSha','tokenLimit','wallMs'].every(k => r[k] === p[k]), 'RUN_MISMATCH');
    require(metrics.every(m => r[m] === null || natural(r[m])), 'INVALID_METRIC');
    const key = r.pairId + ':' + r.variant;
    require(!records.has(key), 'DUPLICATE_RUN'); records.set(key,r);
  }
  const reports = Object.fromEntries(splits.map(s => [s,reportSplit(plan.pairs.filter(p => p.split === s),records)]));
  const states = Object.values(reports).map(r => r.status);
  return { version: 1, planSha: expectedPlanSha, status: states.includes('QUALITY_REGRESSION') ? 'QUALITY_REGRESSION' : states.includes('BUDGET_EXCEEDED') ? 'BUDGET_EXCEEDED' : states.includes('INCOMPLETE') ? 'INCOMPLETE' : 'COMPLETE_NO_OBSERVED_REGRESSION', splits: reports, evidence: 'SUPPLIED_NOT_ATTESTED' };
}
const INPUT_LIMIT = 1024 * 1024;
function decodeInput(bytes) {
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { throw new Error('INVALID_UTF8'); }
}
function readPlan(path) {
  require(statSync(path).isFile(), 'INVALID_PLAN_FILE');
  const fd = openSync(path, 'r');
  try {
    const info = fstatSync(fd);
    require(info.isFile(), 'INVALID_PLAN_FILE');
    require(info.size <= INPUT_LIMIT, 'INPUT_TOO_LARGE');
    const bytes = Buffer.alloc(INPUT_LIMIT + 1);
    let used = 0;
    while (used < bytes.length) {
      const n = readSync(fd, bytes, used, bytes.length - used, null);
      if (!n) return decodeInput(bytes.subarray(0, used));
      used += n;
    }
    throw new Error('INPUT_TOO_LARGE');
  } finally { closeSync(fd); }
}
function readRuns() {
  const bytes = Buffer.alloc(INPUT_LIMIT);
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    let used = 0;
    let done = false;
    const finish = error => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      stdin.removeListener('data', onData);
      stdin.removeListener('end', onEnd);
      if (error) { stdin.destroy(); reject(error); return; }
      try { resolve(decodeInput(bytes.subarray(0, used))); }
      catch (err) { reject(err); }
    };
    const onData = chunk => {
      if (chunk.length > bytes.length - used) { finish(new Error('INPUT_TOO_LARGE')); return; }
      chunk.copy(bytes, used); used += chunk.length;
    };
    const onEnd = () => finish();
    const timer = setTimeout(() => finish(new Error('INPUT_TIMEOUT')), 5000);
    stdin.once('error', error => finish(error));
    stdin.once('end', onEnd);
    stdin.on('data', onData);
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [command, planPath, expected] = process.argv.slice(2);
    require(['digest','compare'].includes(command) && planPath, 'INVALID_COMMAND');
    const plan = JSON.parse(readPlan(planPath));
    if (command === 'digest') console.log(digestPlan(plan));
    else {
      const runs = (await readRuns()).split(/\r?\n/).filter(line => line.trim()).map(line => JSON.parse(line));
      const result = compare(plan,runs,expected); console.log(JSON.stringify(result));
      process.exitCode = result.status === 'COMPLETE_NO_OBSERVED_REGRESSION' ? 0 : 1;
    }
  } catch (error) {
    console.log(JSON.stringify({status:'ERROR', reason: error.message === 'INVALID_UTF8' || /^[A-Z_]+$/.test(error.message) ? error.message : 'INPUT_ERROR'})); process.exitCode = 2;
  }
}
