import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compare, digestPlan } from './compare.mjs';

const sha = c => c.repeat(40);
function fixture() {
  const pair = (id, task, split) => ({ id, task, taskSha: sha(split === 'tuning' ? 'a' : 'f'), split, model: 'model-v1', environmentSha: sha('b'), tokenLimit: 1000, wallMs: 60000, order: 'baseline-first' });
  const plan = { version: 1, baselineSha: sha('c'), candidateSha: sha('d'), pairs: [pair('p1', 'task-one', 'tuning'), pair('p2', 'task-two', 'holdout')] };
  const planSha = digestPlan(plan);
  const runs = plan.pairs.flatMap(p => ['baseline', 'candidate'].map(variant => ({ pairId: p.id, variant, position: variant === 'baseline' ? 1 : 2, planSha, variantSha: variant === 'baseline' ? plan.baselineSha : plan.candidateSha, taskSha: p.taskSha, model: p.model, environmentSha: p.environmentSha, tokenLimit: p.tokenLimit, wallMs: p.wallMs, outcome: 'accepted', criticalRegression: false, evidenceSha: sha('e'), elapsedMs: variant === 'baseline' ? 100 : 80, inputTokens: 20, outputTokens: 10, toolCalls: 2, reviewRounds: 1, ownerInterventions: 0 })));
  return { plan, planSha, runs };
}
const run = f => compare(f.plan, f.runs, f.planSha);
const held = r => r.splits.holdout;

test('paired complete results are reported by split, not as proof of improvement', () => {
  const r = run(fixture());
  assert.equal(r.status, 'COMPLETE_NO_OBSERVED_REGRESSION');
  assert.equal(held(r).expectedPairs, 1);
  assert.equal(held(r).acceptance.baseline, 1);
  assert.equal(held(r).metrics.elapsedMs.candidateTotal, 80);
  assert.equal(held(r).metrics.elapsedMs.delta, -20);
});
test('missing run is incomplete rather than silently discarded', () => {
  const f = fixture(); f.runs.pop();
  const r = run(f);
  assert.equal(r.status, 'INCOMPLETE');
  assert.equal(held(r).observedRuns, 1);
  assert.equal(held(r).metrics, null);
});
test('rejects duplicates and unplanned runs', () => {
  const f = fixture();
  assert.throws(() => run({ ...f, runs: [...f.runs, f.runs[0]] }), /DUPLICATE_RUN/);
  assert.throws(() => run({ ...f, runs: [...f.runs, { ...f.runs[0], pairId: 'extra' }] }), /UNPLANNED_RUN/);
});
test('rejects contaminated split and changed frozen plan', () => {
  const f = fixture(); f.plan.pairs[1].task = f.plan.pairs[0].task;
  assert.throws(() => run(f), /PLAN_DIGEST_MISMATCH/);
  assert.throws(() => compare(f.plan, [], digestPlan(f.plan)), /CROSS_SPLIT_TASK/);
});
test('rejects unmatched observed environment, model, budgets and variant', () => {
  const f = fixture();
  for (const patch of [{ environmentSha: sha('f') }, { model: 'other' }, { tokenLimit: 99 }, { wallMs: 99 }, { variantSha: sha('f') }, { taskSha: sha('f') }, { planSha: 'wrong' }]) {
    const runs = [{ ...f.runs[0], ...patch }, ...f.runs.slice(1)];
    assert.throws(() => run({ ...f, runs }), /RUN_MISMATCH/);
  }
});
test('failed and aborted runs retain costs and are not successes', () => {
  const f = fixture(); f.runs[2].outcome = 'failed'; f.runs[3].outcome = 'aborted';
  const r = held(run(f));
  assert.equal(r.acceptance.baseline, 0); assert.equal(r.acceptance.candidate, 0);
  assert.equal(r.metrics.elapsedMs.candidateTotal, 80);
  assert.equal(r.metrics.elapsedMs.candidatePerAccepted, null);
});
test('quality loss is visible even when candidate is faster', () => {
  const f = fixture(); f.runs[3].outcome = 'failed'; f.runs[3].criticalRegression = true;
  const r = run(f);
  assert.equal(r.status, 'QUALITY_REGRESSION');
  assert.equal(held(r).qualityLossPairs, 1);
  assert.equal(held(r).criticalCandidateRuns, 1);
});
test('unknown metrics never become zero or support a partial saving claim', () => {
  const f = fixture(); f.runs[3].inputTokens = null;
  const r = held(run(f)).metrics.inputTokens;
  assert.equal(r.coveredPairs, 0); assert.equal(r.candidateTotal, null); assert.equal(r.delta, null);
});
test('unknown critical review is incomplete and invalid metrics fail closed', () => {
  const f = fixture(); f.runs[3].criticalRegression = null;
  assert.equal(run(f).status, 'INCOMPLETE');
  for (const value of [-1, 0.5, undefined, '0']) {
    const runs = [{ ...f.runs[0], elapsedMs: value }, ...f.runs.slice(1)];
    assert.throws(() => run({ ...f, runs }), /INVALID_METRIC/);
  }
});
test('rejects invalid or absent evidence and ambiguous split plans', () => {
  const f = fixture();
  assert.throws(() => run({ ...f, runs: [{ ...f.runs[0], evidenceSha: null }, ...f.runs.slice(1)] }), /INVALID_RUN/);
  f.plan.pairs.pop();
  assert.throws(() => compare(f.plan, [], digestPlan(f.plan)), /MISSING_SPLIT/);
});

test('rejects reported execution order inconsistent with frozen pair', () => {
  const f = fixture(); f.runs[0].position = 2;
  assert.throws(() => run(f), /RUN_MISMATCH/);
});
test('over-budget runs cannot be reported as clean comparison', () => {
  const f = fixture(); f.runs[3].elapsedMs = 60001;
  const r = run(f);
  assert.equal(r.status, 'BUDGET_EXCEEDED');
  assert.equal(held(r).budget.candidateExceeded, 1);
  f.runs[3].elapsedMs = 80; f.runs[3].inputTokens = 995;
  assert.equal(run(f).status, 'BUDGET_EXCEEDED');
});
test('unknown budget coverage remains explicit and accepted critical failure is inconsistent', () => {
  const f = fixture(); f.runs[3].inputTokens = null;
  assert.equal(held(run(f)).budget.candidateUnknown, 1);
  f.runs[3].criticalRegression = true;
  assert.throws(() => run(f), /INVALID_RUN/);
});
test('rejects identical task revision in both splits even under new task name', () => {
  const f = fixture(); f.plan.pairs[1].taskSha = f.plan.pairs[0].taskSha;
  assert.throws(() => compare(f.plan, [], digestPlan(f.plan)), /CROSS_SPLIT_REVISION/);
});


test('CLI uses real plan file and JSONL stdin, with distinct success, incomplete and error exit codes', t => {
  const root = mkdtempSync(join(tmpdir(), 'bm-bench-cli-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL('./compare.mjs', import.meta.url));
  const f = fixture();
  f.plan.pairs[1].order = 'candidate-first';
  f.planSha = digestPlan(f.plan);
  for (const r of f.runs) {
    r.planSha = f.planSha;
    r.position = f.plan.pairs.find(p => p.id === r.pairId).order === r.variant + '-first' ? 1 : 2;
  }
  const path = join(root, 'plan with spaces.json');
  writeFileSync(path, JSON.stringify(f.plan));
  const invoke = (args, input = '') => {
    const result = spawnSync(process.execPath, [cli, ...args], { input, encoding: 'utf8', timeout: 10000 });
    assert.equal(result.error, undefined);
    assert.equal(result.signal, null);
    return result;
  };
  const digest = invoke(['digest', path]);
  assert.equal(digest.status, 0);
  assert.equal(digest.stdout.trim(), f.planSha);
  const jsonl = rows => rows.map(r => JSON.stringify(r)).join('\r\n') + '\r\n';
  const verify = (input, expectedCode, expectedStatus, expectedDigest = f.planSha) => {
    const result = invoke(['compare', path, expectedDigest], input);
    assert.equal(result.status, expectedCode);
    assert.equal(JSON.parse(result.stdout).status, expectedStatus);
  };
  verify(jsonl(f.runs), 0, 'COMPLETE_NO_OBSERVED_REGRESSION');
  verify(jsonl(f.runs.slice(0, -1)), 1, 'INCOMPLETE');
  verify(jsonl([...f.runs, f.runs[0]]), 2, 'ERROR');
  verify(jsonl(f.runs), 2, 'ERROR', '0'.repeat(64));
  verify(jsonl(f.runs) + '{broken\n', 2, 'ERROR');
  f.runs[3].outcome = 'failed';
  f.runs[3].criticalRegression = true;
  verify(jsonl(f.runs), 1, 'QUALITY_REGRESSION');
});

test('partial split exposes critical candidate failure without its baseline', () => {
  const f = fixture(); f.runs.splice(2, 1);
  f.runs[2].outcome = 'failed'; f.runs[2].criticalRegression = true;
  const r = run(f); const h = held(r);
  assert.equal(r.status, 'QUALITY_REGRESSION');
  assert.equal(h.missingRuns, 1);
  assert.equal(h.knownViolations.criticalCandidateRuns, 1);
  assert.equal(h.knownViolations.qualityLossPairs, 0);
  assert.equal(h.metrics, null); assert.equal(h.acceptance, null);
});
test('partial split exposes observed pair loss and budget breach together', () => {
  const f = fixture();
  f.plan.pairs.push({ ...f.plan.pairs[1], id: 'p3' });
  f.planSha = digestPlan(f.plan);
  for (const row of f.runs) row.planSha = f.planSha;
  f.runs[3].outcome = 'failed'; f.runs[3].elapsedMs = 60001;
  const r = run(f); const h = held(r);
  assert.equal(r.status, 'QUALITY_REGRESSION');
  assert.equal(h.missingRuns, 2);
  assert.equal(h.knownViolations.qualityLossPairs, 1);
  assert.equal(h.knownViolations.candidateBudgetExceeded, 1);
  assert.equal(h.knownViolations.criticalCandidateRuns, 0);
  assert.equal(h.budget, null); assert.equal(h.metrics, null);
});
test('partial split exposes baseline or candidate budget breach despite unknown metrics', () => {
  for (const variant of ['baseline', 'candidate']) {
    const f = fixture();
    f.runs = f.runs.filter(r => r.pairId !== 'p2' || r.variant === variant);
    const row = f.runs[2]; row.inputTokens = 1001; row.outputTokens = null;
    const r = run(f); const h = held(r);
    assert.equal(r.status, 'BUDGET_EXCEEDED');
    assert.equal(h.missingRuns, 1);
    assert.equal(h.knownViolations[variant + 'BudgetExceeded'], 1);
    assert.equal(h.metrics, null); assert.equal(h.budget, null);
  }
});
