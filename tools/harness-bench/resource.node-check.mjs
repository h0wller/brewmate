import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { digestPlan } from './compare.mjs';

const limit = 1024 * 1024;
const cli = fileURLToPath(new URL('./compare.mjs', import.meta.url));
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'bm-bench-limits-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const pair = (id, split, ch) => ({ id, task: id, taskSha: ch.repeat(40), split, model: 'model-v1', environmentSha: 'b'.repeat(40), tokenLimit: 1000, wallMs: 60000, order: 'baseline-first' });
  const plan = { version: 1, baselineSha: 'c'.repeat(40), candidateSha: 'd'.repeat(40), pairs: [pair('p1', 'tuning', 'a'), pair('p2', 'holdout', 'f')] };
  const planSha = digestPlan(plan);
  const rows = plan.pairs.flatMap(p => ['baseline', 'candidate'].map(variant => ({ pairId: p.id, variant, position: variant === 'baseline' ? 1 : 2, planSha, variantSha: plan[variant + 'Sha'], taskSha: p.taskSha, model: p.model, environmentSha: p.environmentSha, tokenLimit: p.tokenLimit, wallMs: p.wallMs, outcome: 'accepted', criticalRegression: false, evidenceSha: 'e'.repeat(40), elapsedMs: 20, inputTokens: 10, outputTokens: 5, toolCalls: 1, reviewRounds: 1, ownerInterventions: 0 })));
  const path = join(root, 'plan.json');
  writeFileSync(path, JSON.stringify(plan));
  return { root, plan, planSha, rows, path };
}
function invoke(args, input = '') {
  const p = spawnSync(process.execPath, [cli, ...args], { input, encoding: 'utf8', timeout: 10000 });
  assert.equal(p.error, undefined); assert.equal(p.signal, null);
  return { code: p.status, output: p.stdout.trim() };
}
function refusal(result, reason) {
  assert.equal(result.code, 2);
  assert.deepEqual(JSON.parse(result.output), { status: 'ERROR', reason });
}
function pad(bytes) { return Buffer.concat([bytes, Buffer.alloc(limit - bytes.length, 32)]); }

test('benchmark plan file accepts exactly 1 MiB and rejects one additional byte', t => {
  const f = fixture(t);
  const exact = pad(Buffer.from(JSON.stringify(f.plan)));
  writeFileSync(f.path, exact);
  assert.deepEqual(invoke(['digest', f.path]), { code: 0, output: f.planSha });
  writeFileSync(f.path, Buffer.concat([exact, Buffer.from(' ')]));
  refusal(invoke(['digest', f.path]), 'INPUT_TOO_LARGE');
  refusal(invoke(['compare', f.path, f.planSha]), 'INPUT_TOO_LARGE');
});
test('benchmark JSONL accepts exactly 1 MiB and rejects one additional byte', t => {
  const f = fixture(t);
  const exact = pad(Buffer.from(f.rows.map(r => JSON.stringify(r)).join('\r\n') + '\r\n'));
  const args = ['compare', f.path, f.planSha];
  const baseline = invoke(args, f.rows.map(r => JSON.stringify(r)).join('\n'));
  assert.equal(baseline.code, 0);
  assert.deepEqual(invoke(args, exact), baseline);
  refusal(invoke(args, Buffer.concat([exact, Buffer.from(' ')])), 'INPUT_TOO_LARGE');
});
test('benchmark rejects malformed UTF-8 before parsing plan and run rows', t => {
  const f = fixture(t);
  const invalid = Buffer.concat([Buffer.from('{"notes":"PRIVATE'), Buffer.from([0xc3]), Buffer.from('"}')]);
  writeFileSync(f.path, invalid);
  refusal(invoke(['digest', f.path]), 'INVALID_UTF8');
  writeFileSync(f.path, JSON.stringify(f.plan));
  refusal(invoke(['compare', f.path, f.planSha], invalid), 'INVALID_UTF8');
});
test('plan canonicalization bounds nesting without changing digest at allowed depth', t => {
  const f = fixture(t);
  const nested = n => '['.repeat(n) + '0' + ']'.repeat(n);
  writeFileSync(f.path, nested(16));
  assert.deepEqual(invoke(['digest', f.path]), { code: 0, output: digestPlan(JSON.parse(nested(16))) });
  writeFileSync(f.path, nested(17));
  refusal(invoke(['digest', f.path]), 'PLAN_TOO_DEEP');
  assert.throws(() => digestPlan(JSON.parse(nested(17))), /PLAN_TOO_DEEP/);
});
test('benchmark refuses a directory in place of a plan file', t => {
  const f = fixture(t);
  refusal(invoke(['digest', f.root]), 'INVALID_PLAN_FILE');
});
test('benchmark times out without EOF even after complete-looking run rows', async t => {
  const f = fixture(t);
  const child = spawn(process.execPath, [cli, 'compare', f.path, f.planSha], { stdio: ['pipe', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.setEncoding('utf8'); child.stdout.on('data', chunk => { output += chunk; });
  child.stdin.on('error', () => {});
  const result = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error('CLI did not exit on its own deadline')); }, 9000);
    t.after(() => { clearTimeout(timer); if (child.exitCode === null && child.signalCode === null) child.kill(); });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      try { assert.equal(signal, null); resolve({ code, output: output.trim() }); } catch (error) { reject(error); }
    });
    child.stdin.write(f.rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  });
  refusal(result, 'INPUT_TIMEOUT');
});
