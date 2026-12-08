import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { validateAssignment } from './run-binding.mjs';

const sha = x => typeof x === 'string' && /^[0-9a-f]{40}$/.test(x);
const id = x => typeof x === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(x);
const issue = x => Number.isSafeInteger(x) && x > 0;
const pathOk = x => typeof x === 'string' && x.length > 0 && !/[\\\x00-\x1f\x7f\uFFFD]/u.test(x) && x.split('/').every(s => s && s !== '.' && s !== '..');
const uniqueList = (x, valid) => Array.isArray(x) && x.length > 0 && x.every(valid) && new Set(x).size === x.length;
const stages = ['inspect', 'implement', 'verify', 'review', 'handoff'];
const statuses = ['DONE', 'PARTIAL', 'BLOCKED', 'PROPOSAL'];
const metricKeys = ['elapsedMs', 'inputTokens', 'outputTokens', 'toolCalls', 'reviewRounds', 'ownerInterventions'];
const fail = () => { throw new Error('INVALID_INPUT'); };
function validate(c) {
  if (!c || !issue(c.issue) || !sha(c.base) || typeof c.branch !== 'string' || !c.branch || !pathOk(c.branch) || !uniqueList(c.allowedPaths, pathOk) || !uniqueList(c.requiredChecks, id)) fail();
  return c;
}
function git(...args) {
  try {
    return execFileSync('git', ['--no-optional-locks', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 4 * 1024 * 1024, timeout: 10000, killSignal: 'SIGKILL' });
  } catch (error) {
    if (error.code === 'ETIMEDOUT') throw new Error('GIT_TIMEOUT');
    throw error;
  }
}
function split0(raw) { return raw.split('\0').filter(Boolean); }
function snapshot(c) {
  if (realpathSync(git('rev-parse', '--show-toplevel').trim()) !== realpathSync(process.cwd())) fail();
  const head = git('rev-parse', 'HEAD').trim();
  const branch = git('branch', '--show-current').trim();
  if (!sha(head) || branch !== c.branch) throw new Error('BRANCH_MISMATCH');
  try { git('merge-base', '--is-ancestor', c.base, head); } catch (error) {
    if (error.status === 1) throw new Error('BASE_NOT_ANCESTOR');
    throw error;
  }
  const changed = split0(git('diff', '--name-only', '-z', '--no-renames', c.base, head, '--')).sort();
  const dirty = split0(git('status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all', '--ignore-submodules=none')).map(x => x.slice(3)).sort();
  if (![...changed, ...dirty].every(pathOk)) fail();
  if (git('rev-parse', 'HEAD').trim() !== head || git('branch', '--show-current').trim() !== branch) throw new Error('GIT_DRIFT');
  return { issue: c.issue, branch, base: c.base, head, changed, dirty };
}
function gate(c, e, s) {
  const reasons = [];
  if (s.dirty.length) reasons.push('DIRTY_TREE');
  if ([...s.changed, ...s.dirty].some(p => !c.allowedPaths.includes(p))) reasons.push('OUT_OF_SCOPE');
  if (!e || e.head !== s.head) reasons.push('STALE_EVIDENCE');
  const checks = Array.isArray(e?.checks) ? e.checks : [];
  if (checks.some(x => !x || !id(x.id)) || new Set(checks.map(x => x?.id)).size !== checks.length) reasons.push('INVALID_CHECKS');
  for (const key of c.requiredChecks) {
    const check = checks.find(x => x?.id === key);
    if (!check || check.head !== s.head || check.exitCode !== 0) reasons.push('CHECK_NOT_PASSED:' + key);
  }
  if (e?.judge?.head !== s.head || e.judge.verdict !== 'PASS') reasons.push('JUDGE_NOT_PASSED');
  return { status: reasons.length ? 'FAIL' : 'PASS', reasons, snapshot: s, evidence: 'SUPPLIED_NOT_ATTESTED' };
}
function metric(x) {
  if (!issue(x.issue) || !statuses.includes(x.status)) fail();
  const result = { version: 1, type: 'metric', recordedAt: new Date().toISOString(), issue: x.issue, reportedStatus: x.status };
  for (const k of metricKeys) {
    const v = x[k] ?? null;
    if (v !== null && (!Number.isSafeInteger(v) || v < 0)) fail();
    result[k] = v;
  }
  return result;
}
function boundMetric(x) {
  if (Object.keys(x).some(k => !['assignment', 'approvedAssignmentSha', 'status', ...metricKeys].includes(k))) fail();
  const a = validateAssignment(x.assignment, x.approvedAssignmentSha);
  const result = metric({ issue: a.issue, status: x.status, ...Object.fromEntries(metricKeys.map(k => [k, x[k]])) });
  if (Date.parse(result.recordedAt) < Date.parse(a.startedAt)) throw new Error('INVALID_RUN_BINDING');
  return { ...result, version: 2, runId: a.runId, assignmentSha: x.approvedAssignmentSha };
}
function main(cmd, x) {
  if (!x || typeof x !== 'object' || Array.isArray(x)) fail();
  if (cmd === 'metric-bound') return [0, boundMetric(x)];
  if (cmd === 'metric') {
    if (['assignment', 'approvedAssignmentSha', 'runId', 'assignmentSha'].some(k => Object.hasOwn(x, k))) fail();
    return [0, metric(x)];
  }
  const c = validate(x.contract);
  const s = snapshot(c);
  if (cmd === 'gate') { const r = gate(c, x.evidence, s); return [r.status === 'PASS' ? 0 : 1, r]; }
  if (cmd === 'checkpoint') {
    if (!stages.includes(x.stage)) fail();
    const supplied = x.evidence;
    const evidence = !s.dirty.length && gate(c, supplied, s).status === 'PASS' ? {
      head: s.head,
      checks: c.requiredChecks.map(key => ({ id: key, head: s.head, exitCode: 0 })),
      judge: { head: s.head, verdict: 'PASS' },
    } : null;
    return [0, { version: 1, type: 'checkpoint', recordedAt: new Date().toISOString(), stage: x.stage, ...s, allowedPaths: [...c.allowedPaths].sort(), requiredChecks: [...c.requiredChecks].sort(), evidence, evidenceProvenance: evidence ? 'SUPPLIED_NOT_ATTESTED' : 'ABSENT', recheckEvidenceRequired: true, dirtyContentSaved: false }];
  }
  if (cmd === 'resume') {
    const p = x.checkpoint;
    if (!p || p.version !== 1 || p.type !== 'checkpoint' || !stages.includes(p.stage)) fail();
    const equal = ['issue', 'branch', 'base', 'head'].every(k => p[k] === s[k]) && JSON.stringify(p.changed) === JSON.stringify(s.changed) && JSON.stringify(p.allowedPaths) === JSON.stringify([...c.allowedPaths].sort()) && JSON.stringify(p.requiredChecks) === JSON.stringify([...c.requiredChecks].sort());
    const ready = equal && Array.isArray(p.dirty) && p.dirty.length === 0 && s.dirty.length === 0 && s.changed.every(k => c.allowedPaths.includes(k));
    return [ready ? 0 : 1, { status: ready ? 'MATCH' : 'REINSPECT', stage: p.stage, snapshot: s, recheckEvidenceRequired: true }];
  }
  fail();
}
function readInput() {
  const bytes = Buffer.alloc(1024 * 1024);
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
      if (error) {
        stdin.destroy();
        reject(error);
        return;
      }
      try { resolve(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, used))); }
      catch { reject(new Error('INVALID_UTF8')); }
    };
    const onData = chunk => {
      if (chunk.length > bytes.length - used) { finish(new Error('INPUT_TOO_LARGE')); return; }
      chunk.copy(bytes, used);
      used += chunk.length;
    };
    const onEnd = () => finish();
    const timer = setTimeout(() => finish(new Error('INPUT_TIMEOUT')), 5000);
    stdin.once('error', error => finish(error));
    stdin.once('end', onEnd);
    stdin.on('data', onData);
  });
}
try {
  const [code, result] = main(process.argv[2], JSON.parse(await readInput()));
  console.log(JSON.stringify(result)); process.exitCode = code;
} catch (err) {
  const known = ['INVALID_INPUT', 'BRANCH_MISMATCH', 'BASE_NOT_ANCESTOR', 'GIT_DRIFT', 'INPUT_TOO_LARGE', 'INVALID_UTF8', 'INPUT_TIMEOUT', 'GIT_TIMEOUT', 'INVALID_RUN_BINDING'];
  console.log(JSON.stringify({ status: 'ERROR', reason: known.includes(err.message) ? err.message : 'INPUT_OR_GIT_ERROR' })); process.exitCode = 2;
}
