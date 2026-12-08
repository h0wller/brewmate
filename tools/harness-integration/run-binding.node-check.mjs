import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { digestPlan, compare } from '../harness-bench/compare.mjs';

const hash = ch => ch.repeat(40);
const pin = value => createHash('sha256').update(JSON.stringify(Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]])))).digest('hex');
const cli = (name, args, data) => {
  const p = spawnSync(process.execPath, [fileURLToPath(new URL(name, import.meta.url)), ...args], { input: JSON.stringify(data), encoding: 'utf8', timeout: 10000 });
  assert.equal(p.error, undefined); assert.equal(p.signal, null);
  return { code: p.status, body: JSON.parse(p.stdout) };
};
const metric = input => cli('../harness-v2/pilot.mjs', ['metric-bound'], input);
const bound = input => cli('./metric-to-run.mjs', ['bound'], input);
const legacy = input => cli('./metric-to-run.mjs', [], input);
const rejectBound = input => assert.deepEqual(bound(input), { code: 2, body: { status: 'ERROR', reason: 'INVALID_INPUT_OR_RUN' } });
function fixture() {
  const pair = (id, split, ch) => ({ id, task: id, taskSha: hash(ch), split, model: 'model-v1', environmentSha: hash('b'), tokenLimit: 1000, wallMs: 60000, order: 'baseline-first' });
  const plan = { version: 1, baselineSha: hash('c'), candidateSha: hash('d'), pairs: [pair('tune', 'tuning', 'a'), pair('held', 'holdout', 'f')] };
  const approvedDigest = digestPlan(plan);
  const assignment = { version: 1, runId: '00000000-0000-4000-8000-000000000001', issue: 218, planSha: approvedDigest, pairId: 'tune', variant: 'candidate', position: 2, variantSha: plan.candidateSha, taskSha: plan.pairs[0].taskSha, model: 'model-v1', environmentSha: hash('b'), tokenLimit: 1000, wallMs: 60000, startedAt: '2025-01-01T00:00:00.000Z' };
  const input = (a = assignment) => {
    const approvedAssignmentSha = pin(a);
    return { plan, approvedDigest, assignment: a, approvedAssignmentSha, metric: { version: 2, type: 'metric', issue: a.issue, runId: a.runId, assignmentSha: approvedAssignmentSha, recordedAt: '2025-01-01T00:00:01.000Z', reportedStatus: 'DONE', elapsedMs: 20, inputTokens: null, outputTokens: 5, toolCalls: 1, reviewRounds: 0, ownerInterventions: 0 }, identity: { runId: a.runId, assignmentSha: approvedAssignmentSha, finishedAt: '2025-01-01T00:00:02.000Z', outcome: 'failed', criticalRegression: true, evidenceSha: hash('e') } };
  };
  return { plan, approvedDigest, assignment, input };
}

test('P0 metric-bound emits a versioned pinned assignment identity and preserves unknown counters', () => {
  const f = fixture(); const reversed = Object.fromEntries(Object.entries(f.assignment).reverse());
  const r = metric({ assignment: reversed, approvedAssignmentSha: pin(f.assignment), status: 'PARTIAL', elapsedMs: 0 });
  assert.equal(r.code, 0); assert.equal(r.body.version, 2);
  assert.equal(r.body.runId, f.assignment.runId); assert.equal(r.body.assignmentSha, pin(f.assignment));
  assert.equal(r.body.issue, 218); assert.equal(r.body.elapsedMs, 0); assert.equal(r.body.inputTokens, null);
  assert.equal(r.body.reportedStatus, 'PARTIAL'); assert.ok(Date.parse(r.body.recordedAt) >= Date.parse(f.assignment.startedAt));
  const x = f.input();
  const converted = bound({ ...x, metric: r.body, identity: { ...x.identity, finishedAt: r.body.recordedAt } });
  assert.equal(converted.code, 0); assert.equal(converted.body.runId, r.body.runId);
  assert.equal(converted.body.row.inputTokens, null); assert.equal(converted.body.row.outcome, 'failed');
});
test('P0 refuses altered pins, malformed run IDs, future starts and unexpected bound fields', () => {
  const f = fixture(); const a = f.assignment;
  const good = { assignment: a, approvedAssignmentSha: pin(a), status: 'DONE' };
  const invalid = { ...a, runId: 'not-a-uuid' };
  const future = { ...a, startedAt: '9999-01-01T00:00:00.000Z' };
  for (const x of [{ ...good, assignment: { ...a, model: 'other' } }, { ...good, assignment: invalid, approvedAssignmentSha: pin(invalid) }, { ...good, assignment: future, approvedAssignmentSha: pin(future) }, { ...good, notes: 'PRIVATE' }]) {
    const r = metric(x); assert.equal(r.code, 2); assert.ok(!JSON.stringify(r.body).includes('PRIVATE'));
  }
});
test('bound conversion retains run identity, unknown counters and independent critical outcome', () => {
  const f = fixture(); const x = f.input();
  const r = bound(x); assert.equal(r.code, 0);
  assert.equal(r.body.type, 'bound-run'); assert.equal(r.body.version, 2);
  assert.equal(r.body.runId, x.assignment.runId); assert.equal(r.body.assignmentSha, x.approvedAssignmentSha);
  assert.equal(r.body.recordedAt, x.metric.recordedAt); assert.equal(r.body.evidence, 'SUPPLIED_NOT_ATTESTED');
  assert.equal(r.body.row.inputTokens, null); assert.equal(r.body.row.outcome, 'failed'); assert.equal(r.body.row.criticalRegression, true);
  assert.equal(compare(f.plan, [r.body.row], f.approvedDigest).status, 'QUALITY_REGRESSION');
});
test('two attempts for the same issue and slot cannot exchange their metric or evaluation', () => {
  const f = fixture(); const a = f.input(); const b = f.input({ ...f.assignment, runId: '00000000-0000-4000-8000-000000000002' });
  assert.equal(bound(a).code, 0); assert.equal(bound(b).code, 0);
  rejectBound({ ...a, metric: b.metric }); rejectBound({ ...a, identity: b.identity });
  rejectBound({ ...b, metric: a.metric }); rejectBound({ ...b, identity: a.identity });
});
test('bound conversion rejects mismatched frozen plan context even with a recomputed assignment pin', () => {
  const f = fixture();
  for (const patch of [{ planSha: '0'.repeat(64) }, { model: 'other' }, { variantSha: f.plan.baselineSha }, { environmentSha: hash('a') }, { taskSha: hash('f') }, { tokenLimit: 999 }, { wallMs: 1 }, { position: 1 }, { pairId: 'held' }]) rejectBound(f.input({ ...f.assignment, ...patch }));
});
test('bound conversion rejects mismatched timestamps, identity digest and noncanonical or extra data', () => {
  const f = fixture(); const x = f.input();
  for (const patch of [{ recordedAt: '2024-12-31T23:59:59.000Z' }, { recordedAt: '2025-01-01T00:00:03.000Z' }, { recordedAt: '2025-01-01T00:00:01Z' }, { assignmentSha: '0'.repeat(64) }, { issue: 219 }, { raw: 'PRIVATE' }]) rejectBound({ ...x, metric: { ...x.metric, ...patch } });
  rejectBound({ ...x, identity: { ...x.identity, assignmentSha: '0'.repeat(64) } });
  rejectBound({ ...x, approvedAssignmentSha: '0'.repeat(64) });
});
test('legacy manual records remain compatible but cannot enter the explicit bound conversion mode', () => {
  const f = fixture(); const x = f.input();
  const { version, runId, assignmentSha, ...metricFields } = x.metric;
  assert.equal(version, 2); assert.equal(runId, x.assignment.runId); assert.equal(assignmentSha, x.approvedAssignmentSha);
  const { version: assignmentVersion, runId: assignedRun, startedAt, ...fields } = x.assignment;
  assert.equal(assignmentVersion, 1); assert.equal(assignedRun, runId); assert.ok(startedAt);
  const manual = { plan: f.plan, approvedDigest: f.approvedDigest, metric: { version: 1, ...metricFields }, identity: { ...fields, outcome: 'failed', criticalRegression: true, evidenceSha: hash('e') } };
  assert.equal(legacy(manual).code, 0); rejectBound(manual);
  assert.equal(legacy(x).code, 2);
});
test('legacy P0 metric mode refuses reserved binding fields instead of silently dropping them', () => {
  const f = fixture();
  const r = cli('../harness-v2/pilot.mjs', ['metric'], { issue: 218, status: 'DONE', assignment: f.assignment, approvedAssignmentSha: pin(f.assignment) });
  assert.equal(r.code, 2);
  assert.equal(cli('../harness-v2/pilot.mjs', ['metric'], { issue: 218, status: 'PARTIAL' }).body.version, 1);
});

const batch = (f, runs) => cli('./metric-to-run.mjs', ['bound-batch'], {
  plan: f.plan, approvedDigest: f.approvedDigest, runs: runs.map(({ assignment, approvedAssignmentSha, metric, identity }) => ({ assignment, approvedAssignmentSha, metric, identity })),
});
test('batch treats exact repeats as one run and keeps distinct planned slots', () => {
  const f = fixture(), a = f.input();
  const b = f.input({ ...f.assignment, runId: '00000000-0000-4000-8000-000000000002', variant: 'baseline', variantSha: f.plan.baselineSha, position: 1 });
  const result = batch(f, [a, b, structuredClone(a)]);
  assert.equal(result.code, 0);
  assert.equal(result.body.status, 'STAGED');
  assert.equal(result.body.distinctRuns, 2);
  assert.equal(result.body.replayedRuns, 1);
  assert.deepEqual(result.body.stagedRunIds, [a.assignment.runId, b.assignment.runId]);
  assert.equal(result.body.evidence, 'SUPPLIED_NOT_ATTESTED');
  assert.equal(Object.hasOwn(result.body, 'rows'), false);
});
test('batch detects different evidence under same ID regardless of arrival order', () => {
  const f = fixture(), a = f.input();
  for (const b of [
    { ...a, metric: { ...a.metric, outputTokens: 6 } },
    { ...a, identity: { ...a.identity, finishedAt: '2025-01-01T00:00:03.000Z' } },
    { ...a, metric: { ...a.metric, reportedStatus: 'PARTIAL' } },
  ]) {
    for (const inputs of [[a, b, a], [b, a]]) {
      const result = batch(f, inputs);
      assert.equal(result.code, 1);
      assert.equal(result.body.status, 'CONFLICT');
      assert.deepEqual(result.body.stagedRunIds, []);
      assert.deepEqual(result.body.conflicts, [{ reason: 'RUN_ID_CONFLICT', runIds: [a.assignment.runId] }]);
    }
  }
});
test('batch with different IDs for the same planned slot refuses to select one', () => {
  const f = fixture(), a = f.input();
  const b = f.input({ ...f.assignment, runId: '00000000-0000-4000-8000-000000000002' });
  const result = batch(f, [a, b]);
  assert.equal(result.code, 1);
  assert.equal(result.body.status, 'CONFLICT');
  assert.deepEqual(result.body.stagedRunIds, []);
  assert.deepEqual(result.body.conflicts, [{ reason: 'SLOT_CONFLICT', runIds: [a.assignment.runId, b.assignment.runId] }]);
});
test('batch rejects invalid later input without a partial success', () => {
  const f = fixture(), a = f.input(), b = { ...a, identity: { ...a.identity, finishedAt: undefined, data: 'PRIVATE' } };
  assert.deepEqual(batch(f, [a, b]), { code: 2, body: { status: 'ERROR', reason: 'INVALID_INPUT_OR_RUN' } });
  assert.equal(batch(f, []).code, 2);
});
test('batch has a bounded count and canonical structured replay matching', () => {
  const f = fixture(), a = f.input(), flipped = structuredClone(a);
  flipped.metric = Object.fromEntries(Object.entries(flipped.metric).reverse());
  assert.equal(batch(f, Array.from({ length: 64 }, () => flipped)).body.replayedRuns, 63);
  assert.equal(batch(f, Array.from({ length: 65 }, () => a)).code, 2);
});
