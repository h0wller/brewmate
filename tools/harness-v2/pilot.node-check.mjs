import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const cli = fileURLToPath(new URL('./pilot.mjs', import.meta.url));
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'bm-harness-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-b', 'pilot');
  git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
  writeFileSync(join(root, 'allowed.txt'), 'base'); git('add', '.'); git('commit', '-m', 'base');
  const base = git('rev-parse', 'HEAD');
  writeFileSync(join(root, 'allowed.txt'), 'change'); git('commit', '-am', 'change');
  const head = git('rev-parse', 'HEAD');
  const contract = { issue: 209, branch: 'pilot', base, allowedPaths: ['allowed.txt'], requiredChecks: ['unit'] };
  const evidence = { head, checks: [{ id: 'unit', head, exitCode: 0 }], judge: { head, verdict: 'PASS' } };
  const run = (cmd, data) => {
    const p = spawnSync(process.execPath, [cli, cmd], { cwd: root, input: JSON.stringify(data), encoding: 'utf8' });
    assert.equal(p.signal, null); return { code: p.status, body: JSON.parse(p.stdout) };
  };
  return { root, git, contract, evidence, run };
}
test('gate accepts clean in-scope commit with matching supplied evidence', t => {
  const f = fixture(t); const r = f.run('gate', f);
  assert.equal(r.code, 0); assert.equal(r.body.status, 'PASS');
});
test('gate rejects missing, failing, duplicate or stale required checks and non-PASS Judge', t => {
  const f = fixture(t);
  for (const evidence of [
    { ...f.evidence, checks: [] },
    { ...f.evidence, checks: [{ ...f.evidence.checks[0], exitCode: 1 }] },
    { ...f.evidence, checks: [f.evidence.checks[0], f.evidence.checks[0]] },
    { ...f.evidence, checks: [{ ...f.evidence.checks[0], head: f.contract.base }] },
    { ...f.evidence, judge: { ...f.evidence.judge, verdict: 'INSUFFICIENT EVIDENCE' } },
    { ...f.evidence, judge: { ...f.evidence.judge, head: f.contract.base } },
    { ...f.evidence, head: f.contract.base },
  ]) assert.equal(f.run('gate', { contract: f.contract, evidence }).code, 1);
});
test('gate rejects dirty and untracked files even when in scope', t => {
  const f = fixture(t); writeFileSync(join(f.root, 'allowed.txt'), 'dirty');
  assert.equal(f.run('gate', f).code, 1);
  f.git('restore', 'allowed.txt'); writeFileSync(join(f.root, 'new.txt'), 'new');
  assert.equal(f.run('gate', f).code, 1);
});
test('gate rejects committed rename outside scope and stale HEAD', t => {
  const f = fixture(t); renameSync(join(f.root, 'allowed.txt'), join(f.root, 'other.txt'));
  f.git('add', '-A'); f.git('commit', '-m', 'rename');
  assert.equal(f.run('gate', f).code, 1);
  const head = f.git('rev-parse', 'HEAD');
  const evidence = { head, checks: [{ id: 'unit', head, exitCode: 0 }], judge: { head, verdict: 'PASS' } };
  assert.ok(f.run('gate', { contract: f.contract, evidence }).body.reasons.includes('OUT_OF_SCOPE'));
});
test('gate rejects invalid contract, wrong branch and non-ancestor base', t => {
  const f = fixture(t);
  for (const contract of [{ ...f.contract, requiredChecks: [] }, { ...f.contract, branch: 'wrong' }, { ...f.contract, base: 'HEAD' }]) {
    assert.notEqual(f.run('gate', { contract, evidence: f.evidence }).code, 0);
  }
  f.git('switch', '--orphan', 'other'); f.git('commit', '--allow-empty', '-m', 'unrelated');
  assert.notEqual(f.run('gate', { contract: { ...f.contract, branch: 'other' }, evidence: f.evidence }).code, 0);
});
test('checkpoint retains only structured data; resume detects drift and refuses dirty recovery', t => {
  const f = fixture(t);
  const c = f.run('checkpoint', { contract: f.contract, stage: 'review', notes: 'DO NOT COPY' });
  assert.equal(c.code, 0); assert.ok(!JSON.stringify(c.body).includes('DO NOT COPY'));
  assert.equal(f.run('resume', { contract: f.contract, checkpoint: c.body }).code, 0);
  writeFileSync(join(f.root, 'allowed.txt'), 'dirty');
  assert.equal(f.run('resume', { contract: f.contract, checkpoint: c.body }).code, 1);
  const dirty = f.run('checkpoint', { contract: f.contract, stage: 'implement' });
  assert.equal(dirty.code, 0); assert.equal(f.run('resume', { contract: f.contract, checkpoint: dirty.body }).code, 1);
  f.git('commit', '-am', 'changed');
  assert.equal(f.run('resume', { contract: f.contract, checkpoint: c.body }).code, 1);
});
test('metric records unknowns as null, excludes extra fields, rejects negative values', t => {
  const f = fixture(t);
  const r = f.run('metric', { issue: 209, status: 'PARTIAL', elapsedMs: 0, notes: 'DO NOT COPY' });
  assert.equal(r.code, 0); assert.equal(r.body.elapsedMs, 0); assert.equal(r.body.inputTokens, null);
  assert.ok(!JSON.stringify(r.body).includes('DO NOT COPY'));
  assert.equal(f.run('metric', { issue: 209, status: 'DONE', inputTokens: -1 }).code, 2);
});
test('checkpoint binds contract and preserves only current supplied evidence identifiers', t => {
  const f = fixture(t);
  const r = f.run('checkpoint', { contract: f.contract, stage: 'review', evidence: { ...f.evidence, raw: 'DO NOT COPY' } });
  assert.equal(r.code, 0);
  assert.deepEqual(r.body.requiredChecks, ['unit']);
  assert.deepEqual(r.body.evidence, f.evidence);
  assert.ok(!JSON.stringify(r.body).includes('DO NOT COPY'));
  assert.equal(f.run('resume', { contract: { ...f.contract, requiredChecks: ['lint'] }, checkpoint: r.body }).code, 1);
  writeFileSync(join(f.root, 'allowed.txt'), 'dirty');
  assert.equal(f.run('checkpoint', { contract: f.contract, stage: 'verify', evidence: f.evidence }).body.evidence, null);
});

test('clean checkpoint and matching resume never attest supplied or absent evidence', t => {
  const f = fixture(t);
  for (const supplied of [undefined, f.evidence]) {
    const c = f.run('checkpoint', { contract: f.contract, stage: 'review', evidence: supplied });
    assert.equal(c.code, 0);
    assert.equal(c.body.evidenceProvenance, supplied ? 'SUPPLIED_NOT_ATTESTED' : 'ABSENT');
    assert.equal(c.body.recheckEvidenceRequired, true);
    assert.equal(c.body.dirtyContentSaved, false);
    const r = f.run('resume', { contract: f.contract, checkpoint: c.body });
    assert.equal(r.code, 0);
    assert.equal(r.body.status, 'MATCH');
    assert.equal(r.body.recheckEvidenceRequired, true);
  }
});
test('legacy v1 checkpoint remains navigable but never authorizes evidence reuse', t => {
  const f = fixture(t);
  const c = f.run('checkpoint', { contract: f.contract, stage: 'review', evidence: f.evidence });
  const { evidenceProvenance, recheckEvidenceRequired, dirtyContentSaved, ...legacy } = c.body;
  const r = f.run('resume', { contract: f.contract, checkpoint: legacy });
  assert.equal(r.code, 0); assert.equal(r.body.status, 'MATCH');
  assert.equal(r.body.recheckEvidenceRequired, true);
});
test('dirty checkpoint records no content backup and resume never alters dirty bytes', t => {
  const f = fixture(t);
  const path = join(f.root, 'allowed.txt');
  writeFileSync(path, 'dirty content must survive');
  const c = f.run('checkpoint', { contract: f.contract, stage: 'implement', evidence: f.evidence });
  assert.equal(c.code, 0); assert.equal(c.body.evidence, null);
  assert.equal(c.body.evidenceProvenance, 'ABSENT');
  assert.equal(c.body.dirtyContentSaved, false);
  assert.equal(c.body.recheckEvidenceRequired, true);
  const r = f.run('resume', { contract: f.contract, checkpoint: c.body });
  assert.equal(r.code, 1); assert.equal(r.body.status, 'REINSPECT');
  assert.equal(r.body.recheckEvidenceRequired, true);
  assert.equal(f.git('diff', '--', 'allowed.txt').includes('+dirty content must survive'), true);
});

function metricInput(input) {
  const p = spawnSync(process.execPath, [cli, 'metric'], { input, encoding: 'utf8', timeout: 10000 });
  assert.equal(p.error, undefined); assert.equal(p.signal, null);
  return { code: p.status, body: JSON.parse(p.stdout) };
}
test('P0 accepts exactly 1 MiB of UTF-8 bytes and refuses one byte more', () => {
  const limit = 1024 * 1024;
  const json = Buffer.from('{"issue":209,"status":"PARTIAL","notes":"é"}');
  const boundary = Buffer.concat([json, Buffer.alloc(limit - json.length, 32)]);
  assert.equal(boundary.length, limit);
  const ok = metricInput(boundary);
  assert.equal(ok.code, 0); assert.equal(ok.body.reportedStatus, 'PARTIAL');
  assert.ok(!Object.hasOwn(ok.body, 'notes'));
  assert.deepEqual(metricInput(Buffer.concat([boundary, Buffer.from(' ')])), {
    code: 2, body: { status: 'ERROR', reason: 'INPUT_TOO_LARGE' },
  });
});
test('P0 refuses malformed UTF-8 even in otherwise valid JSON ignored fields', () => {
  const prefix = Buffer.from('{"issue":209,"status":"DONE","notes":"PRIVATE');
  for (const invalid of [Buffer.from([0xc3]), Buffer.from([0xff])]) {
    const input = Buffer.concat([prefix, invalid, Buffer.from('"}')]);
    assert.deepEqual(metricInput(input), { code: 2, body: { status: 'ERROR', reason: 'INVALID_UTF8' } });
  }
});
test('P0 preserves refusal of empty, truncated JSON and UTF-8 BOM', () => {
  for (const input of ['', '{"issue":209', '\uFEFF{"issue":209,"status":"DONE"}']) {
    assert.deepEqual(metricInput(Buffer.from(input)), { code: 2, body: { status: 'ERROR', reason: 'INPUT_OR_GIT_ERROR' } });
  }
});

test('P0 times out on a held-open input stream, even with complete-looking JSON', async t => {
  const { spawn } = await import('node:child_process');
  const runOpen = input => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, 'metric'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => { output += chunk; });
    child.stdin.on('error', () => {});
    child.once('error', reject);
    const guard = setTimeout(() => { child.kill(); reject(new Error('CLI did not exit on its own deadline')); }, 9000);
    t.after(() => { clearTimeout(guard); if (child.exitCode === null && child.signalCode === null) child.kill(); });
    child.once('close', (code, signal) => {
      clearTimeout(guard);
      try { assert.equal(signal, null); resolve({ code, body: JSON.parse(output) }); }
      catch (error) { reject(error); }
    });
    child.stdin.write(input);
  });
  const results = await Promise.all([
    runOpen('{"issue":209,"status":"DONE"}'),
    runOpen('{"issue":209'),
  ]);
  for (const result of results) assert.deepEqual(result, { code: 2, body: { status: 'ERROR', reason: 'INPUT_TIMEOUT' } });
});
test('P0 applies Git subprocess deadline and distinguishes a simulated ancestry timeout', t => {
  const f = fixture(t);
  const root = mkdtempSync(join(tmpdir(), 'bm-git-timeout-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mock = join(root, 'mock.mjs');
  writeFileSync(mock, `import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
const real = cp.execFileSync;
cp.execFileSync = function (file, args, options) {
  if (file === 'git') {
    if (options.timeout !== 10000 || options.killSignal !== 'SIGKILL') throw new Error('Missing Git deadline');
    if (args.includes('merge-base')) throw Object.assign(new Error('Synthetic timeout'), { code: 'ETIMEDOUT' });
  }
  return real(file, args, options);
};
syncBuiltinESMExports();
`);
  const p = spawnSync(process.execPath, ['--import', pathToFileURL(mock).href, cli, 'gate'], {
    cwd: f.root, input: JSON.stringify({ contract: f.contract, evidence: f.evidence }), encoding: 'utf8', timeout: 5000,
  });
  assert.equal(p.error, undefined); assert.equal(p.signal, null); assert.equal(p.status, 2);
  assert.deepEqual(JSON.parse(p.stdout), { status: 'ERROR', reason: 'GIT_TIMEOUT' });
  f.git('switch', '--orphan', 'unrelated'); f.git('commit', '--allow-empty', '-m', 'unrelated');
  assert.deepEqual(f.run('gate', { contract: { ...f.contract, branch: 'unrelated' }, evidence: f.evidence }), {
    code: 2, body: { status: 'ERROR', reason: 'BASE_NOT_ANCESTOR' },
  });
});
