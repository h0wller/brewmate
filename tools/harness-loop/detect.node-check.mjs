import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { analyze } from './detect.mjs';

const hash = n => n.toString(16).padStart(64, '0');
function events(actions, options = {}) {
  return actions.map((a, i) => ({ seq: i + 1, state: hash(99), action: hash(a), kind: 'test', outcome: 'failed', ...options }));
}
const warn = (rows, period) => {
  const r = analyze(rows);
  assert.equal(r.status, 'WARN');
  assert.equal(r.period, period);
  return r;
};
const none = rows => assert.deepEqual(analyze(rows), { status: 'NO_SIGNAL' });

test('three unchanged failed test calls warn, two do not', () => {
  none(events([1, 1]));
  assert.deepEqual(warn(events([1, 1, 1]), 1), { status: 'WARN', period: 1, repeats: 3, firstSeq: 1, lastSeq: 3 });
});
test('repeated successful reads warn but passing tests do not', () => {
  warn(events([1, 1, 1], { kind: 'read', outcome: 'succeeded' }), 1);
  none(events([1, 1, 1], { outcome: 'succeeded' }));
});
test('alternating two-action loop and three-action loop are detected', () => {
  warn(events([1, 2, 1, 2, 1, 2]), 2);
  warn(events([1, 2, 3, 1, 2, 3, 1, 2, 3]), 3);
  none(events([1, 2, 3, 1, 2, 3]));
});
test('state change breaks the loop even when the command is identical', () => {
  const rows = events([1, 1, 1, 1]);
  rows[2].state = rows[3].state = hash(100);
  none(rows);
  rows.push({ ...rows[3], seq: 5 });
  assert.equal(warn(rows, 1).firstSeq, 3);
});
test('unknown state or outcome breaks continuity', () => {
  const rows = events([1, 1, 1, 1, 1]);
  rows[2].state = null;
  none(rows);
  rows[2].state = hash(99);
  rows[2].outcome = 'unknown';
  none(rows);
});
test('non-read/test action and successful test break continuity', () => {
  const rows = events([1, 1, 1, 1, 1]);
  rows[2].kind = 'other';
  none(rows);
  rows[2].kind = 'test';
  rows[2].outcome = 'succeeded';
  none(rows);
});
test('missing events break continuity and out-of-order events are rejected', () => {
  const rows = events([1, 1, 1, 1]);
  rows[2].seq = 4; rows[3].seq = 5;
  none(rows);
  rows[3].seq = 3;
  assert.throws(() => analyze(rows), /INVALID_EVENTS/);
});
test('warning describes only current suffix, not resolved historical loops', () => {
  none(events([1, 1, 1, 2]));
  const r = warn(events([9, 1, 2, 1, 2, 1, 2, 1, 2]), 2);
  assert.equal(r.firstSeq, 2); assert.equal(r.repeats, 4);
});
test('mixed outcomes are not conflated', () => {
  const rows = events([1, 1, 1], { kind: 'read' });
  rows[1].outcome = 'succeeded';
  none(rows);
});
test('strict validation rejects raw fields, invalid hashes, unsafe sequence and overlarge input', () => {
  for (const rows of [null, [{}], [{ ...events([1])[0], raw: 'private' }], events([1], { action: 'plain' }), events([1], { seq: 0 }), events([1], { seq: Number.MAX_SAFE_INTEGER + 1 }), events([1], { kind: 'unknown' }), events(Array(257).fill(1))]) {
    assert.throws(() => analyze(rows), /INVALID_EVENTS/);
  }
  none([]);
});
test('CLI warns without stopping, rejects malformed input without echoing it', () => {
  const cli = fileURLToPath(new URL('./detect.mjs', import.meta.url));
  const run = input => spawnSync(process.execPath, [cli], { input, encoding: 'utf8', timeout: 5000 });
  const w = run(JSON.stringify(events([1, 1, 1])));
  assert.equal(w.status, 0); assert.equal(JSON.parse(w.stdout).status, 'WARN');
  const n = run('[]'); assert.equal(n.status, 0); assert.equal(JSON.parse(n.stdout).status, 'NO_SIGNAL');
  const bad = run('[{"private":"NEVER_ECHO"}]');
  assert.equal(bad.status, 2); assert.equal(JSON.parse(bad.stdout).status, 'ERROR');
  assert.ok(!(`${bad.stdout}${bad.stderr}`).includes('NEVER_ECHO'));
  assert.equal(run('{broken').status, 2);
});
test('CLI bounds input bytes even when oversized JSON is syntactically valid', () => {
  const cli = fileURLToPath(new URL('./detect.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [cli], { input: ' '.repeat(128 * 1024) + '[]', encoding: 'utf8', timeout: 5000 });
  assert.equal(result.status, 2);
  assert.equal(JSON.parse(result.stdout).status, 'ERROR');
});
