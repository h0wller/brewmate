import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const verify = join(here, 'verify.mjs')
const durableRoot = join(homedir(), '.brewmate-verify-test')
await mkdir(durableRoot, { recursive: true })

const git = (cwd, args) => {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim()
}

async function fixture() {
  const repo = await mkdtemp(join(tmpdir(), 'verify-v0-repo-'))
  git(repo, ['init', '-q'])
  git(repo, ['config', 'user.email', 'qa@example.invalid'])
  git(repo, ['config', 'user.name', 'QA'])
  await writeFile(join(repo, 'tracked.txt'), 'one\n')
  git(repo, ['add', '.'])
  git(repo, ['commit', '-qm', 'base'])
  const evidence = join(durableRoot, 'ev-' + Math.random().toString(16).slice(2))
  return { repo, evidence }
}

function run(cwd, args) {
  return spawnSync(process.execPath, [verify, ...args], {
    cwd, encoding: 'utf8', timeout: 30_000, windowsHide: true,
  })
}

async function manifest(evidence) {
  return JSON.parse(await readFile(join(evidence, 'manifest.json'), 'utf8'))
}

async function cleanup({ repo, evidence }) {
  await rm(repo, { recursive: true, force: true })
  await rm(evidence, { recursive: true, force: true })
}

test('unparseable zero-exit command is COMMAND_OK, not PASS', async () => {
  const f = await fixture()
  try {
    const result = run(f.repo, ['--task', 'unparsed', '--evidence', f.evidence, '--', process.execPath, '-e', 'console.log("hello")'])
    assert.equal(result.status, 0, result.stderr)
    const m = await manifest(f.evidence)
    assert.equal(m.outcome, 'COMMAND_OK')
    assert.equal(m.requiresReview, true)
    assert.equal(m.checks.executed, null)
  } finally { await cleanup(f) }
})

test('parsed all-pass output is PASS', async () => {
  const f = await fixture()
  try {
    const result = run(f.repo, ['--task', 'pass', '--evidence', f.evidence, '--', process.execPath, '-e', 'console.log("Tests  2 passed (2)")'])
    assert.equal(result.status, 0, result.stderr)
    const m = await manifest(f.evidence)
    assert.equal(m.outcome, 'PASS')
    assert.equal(m.checks.passed, 2)
    assert.equal(m.checks.failed, 0)
    assert.equal(m.checks.skipped, 0)
  } finally { await cleanup(f) }
})

test('skips are separate and never counted as success', async () => {
  const f = await fixture()
  try {
    const result = run(f.repo, ['--task', 'skip', '--evidence', f.evidence, '--', process.execPath, '-e', 'console.log("Tests  1 passed | 1 skipped (2)")'])
    assert.equal(result.status, 0, result.stderr)
    const m = await manifest(f.evidence)
    assert.equal(m.outcome, 'PASS_WITH_SKIPS')
    assert.equal(m.checks.passed, 1)
    assert.equal(m.checks.skipped, 1)
    assert.equal(m.requiresReview, true)
  } finally { await cleanup(f) }
})

test('--require-no-skips turns a skipped run into exit 1', async () => {
  const f = await fixture()
  try {
    const result = run(f.repo, ['--task', 'skip-strict', '--require-no-skips', '--evidence', f.evidence, '--', process.execPath, '-e', 'console.log("Tests  1 passed | 1 skipped (2)")'])
    assert.equal(result.status, 1, result.stderr)
    const m = await manifest(f.evidence)
    assert.equal(m.outcome, 'PASS_WITH_SKIPS')
    assert.equal(m.requiresReview, true)
    assert.equal(m.result.blockedBySkips, true)
  } finally { await cleanup(f) }
})

test('non-zero command exit is FAIL', async () => {
  const f = await fixture()
  try {
    const result = run(f.repo, ['--task', 'fail', '--evidence', f.evidence, '--', process.execPath, '-e', 'process.exit(3)'])
    assert.equal(result.status, 1, result.stderr)
    const m = await manifest(f.evidence)
    assert.equal(m.outcome, 'FAIL')
    assert.equal(m.result.commandExitCode, 3)
  } finally { await cleanup(f) }
})

test('dirty tracked tree stops before running the command', async () => {
  const f = await fixture()
  try {
    await writeFile(join(f.repo, 'tracked.txt'), 'changed\n')
    const sentinel = join(f.repo, 'sentinel.txt')
    const result = run(f.repo, ['--task', 'dirty', '--evidence', f.evidence, '--', process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(sentinel)}, 'x')`])
    assert.equal(result.status, 2)
    assert.match(result.stderr, /PREFLIGHT/)
    assert.equal(existsSync(sentinel), false)
  } finally { await cleanup(f) }
})

test('untracked files require an explicit flag and are recorded', async () => {
  const f = await fixture()
  try {
    await writeFile(join(f.repo, 'untracked.txt'), 'x\n')
    const denied = run(f.repo, ['--task', 'untracked', '--evidence', f.evidence, '--', process.execPath, '-e', 'process.exit(0)'])
    assert.equal(denied.status, 2)
    const allowed = run(f.repo, ['--task', 'untracked', '--allow-untracked', '--evidence', f.evidence, '--', process.execPath, '-e', 'process.exit(0)'])
    assert.equal(allowed.status, 0, allowed.stderr)
    const m = await manifest(f.evidence)
    assert.equal(m.git.untrackedBefore.allowed, true)
    assert.equal(m.git.untrackedBefore.count, 1)
  } finally { await cleanup(f) }
})

test('tree change during the command is TREE_CHANGED even when the command exits 0', async () => {
  const f = await fixture()
  try {
    const result = run(f.repo, ['--task', 'tree-change', '--evidence', f.evidence, '--', process.execPath, '-e', "require('fs').appendFileSync('tracked.txt','x')"])
    assert.equal(result.status, 2, result.stderr)
    const m = await manifest(f.evidence)
    assert.equal(m.outcome, 'TREE_CHANGED')
    assert.equal(m.git.treeChanged, true)
    assert.equal(m.result.commandExitCode, 0)
  } finally { await cleanup(f) }
})

test('new untracked output is recorded and cannot be a confirmed PASS', async () => {
  const f = await fixture()
  try {
    const result = run(f.repo, ['--task', 'new-untracked', '--evidence', f.evidence, '--', process.execPath, '-e', "require('fs').writeFileSync('new.txt','x'); console.log('Tests  1 passed (1)')"])
    assert.equal(result.status, 0, result.stderr)
    const m = await manifest(f.evidence)
    assert.equal(m.outcome, 'UNTRACKED_CHANGED')
    assert.equal(m.git.untrackedAfter.count, 1)
    assert.equal(m.requiresReview, true)
  } finally { await cleanup(f) }
})

test('changing content of an allowed untracked file cannot be a confirmed PASS', async () => {
  const f = await fixture()
  try {
    await writeFile(join(f.repo, 'allowed.txt'), 'one\n')
    const result = run(f.repo, ['--task', 'allowed-change', '--allow-untracked', '--evidence', f.evidence, '--', process.execPath, '-e', "require('fs').writeFileSync('allowed.txt','two\\n'); console.log('Tests  1 passed (1)')"])
    assert.equal(result.status, 0, result.stderr)
    const m = await manifest(f.evidence)
    assert.equal(m.outcome, 'UNTRACKED_CHANGED')
    assert.equal(m.requiresReview, true)
    assert.equal(m.git.untrackedChanged, true)
    assert.notEqual(m.git.untrackedBefore.contentSha256, m.git.untrackedAfter.contentSha256)
  } finally { await cleanup(f) }
})

test('allowed symlink target is not treated as verified input', async (t) => {
  const f = await fixture()
  const outside = await mkdtemp(join(tmpdir(), 'verify-v0-link-'))
  try {
    const target = join(outside, 'input.txt')
    await writeFile(target, 'one')
    try { await symlink(target, join(f.repo, 'allowed-link.txt'), 'file') }
    catch (error) {
      if (['EPERM', 'EACCES', 'ENOSYS', 'ENOTSUP'].includes(error?.code)) {
        t.skip('symbolic link creation is not supported or permitted here')
        return
      }
      throw error
    }
    const result = run(f.repo, ['--task', 'allowed-symlink', '--allow-untracked', '--evidence', f.evidence, '--', process.execPath, '-e', "require('fs').writeFileSync('allowed-link.txt','two'); console.log('Tests  1 passed (1)')"])
    const m = await manifest(f.evidence)
    assert.equal((await readFile(target, 'utf8')), 'two')
    assert.equal(result.status, 2)
    assert.equal(m.outcome, 'UNTRACKED_UNVERIFIABLE')
    assert.equal(m.requiresReview, true)
    assert.equal(m.git.untrackedAfter.oversized, true)
  } finally { await cleanup(f); await rm(outside, { recursive: true, force: true }) }
})

test('oversized allowed input cannot be reported as a verified PASS', async () => {
  const f = await fixture()
  try {
    await writeFile(join(f.repo, 'large.bin'), Buffer.alloc(8 * 1024 * 1024 + 1))
    const result = run(f.repo, ['--task', 'oversized', '--allow-untracked', '--evidence', f.evidence, '--', process.execPath, '-e', "console.log('Tests  1 passed (1)')"])
    const m = await manifest(f.evidence)
    assert.equal(result.status, 2)
    assert.equal(m.outcome, 'UNTRACKED_UNVERIFIABLE')
    assert.equal(m.requiresReview, true)
    assert.equal(m.git.untrackedBefore.oversized, true)
  } finally { await cleanup(f) }
})

test('timeout is BLOCKED exit 3 and is bounded', async () => {
  const f = await fixture()
  try {
    const result = run(f.repo, ['--task', 'timeout', '--timeout-ms', '300', '--evidence', f.evidence, '--', process.execPath, '-e', 'setTimeout(() => {}, 5000)'])
    assert.equal(result.status, 3, result.stderr)
    const m = await manifest(f.evidence)
    assert.equal(m.outcome, 'BLOCKED')
    assert.equal(m.result.timedOut, true)
    assert.ok(m.timing.durationMs < 5000)
  } finally { await cleanup(f) }
})

test('missing command is BLOCKED exit 3', async () => {
  const f = await fixture()
  try {
    const result = run(f.repo, ['--task', 'missing', '--evidence', f.evidence, '--', 'definitely-not-a-command-138'])
    assert.equal(result.status, 3, result.stderr)
    const m = await manifest(f.evidence)
    assert.equal(m.outcome, 'BLOCKED')
    assert.equal(m.result.blockedReason, 'SPAWN_ERROR')
  } finally { await cleanup(f) }
})

test('temp evidence is rejected by default', async () => {
  const f = await fixture()
  try {
    const tempEvidence = join(tmpdir(), 'verify-v0-temp-' + Date.now())
    const result = run(f.repo, ['--task', 'temp', '--evidence', tempEvidence, '--', process.execPath, '-e', 'process.exit(0)'])
    assert.equal(result.status, 2)
    assert.match(result.stderr, /durable directory/)
  } finally { await cleanup(f) }
})

test('exact expected HEAD is checked', async () => {
  const f = await fixture()
  try {
    const result = run(f.repo, ['--task', 'head', '--expected-head', '0'.repeat(40), '--evidence', f.evidence, '--', process.execPath, '-e', 'process.exit(0)'])
    assert.equal(result.status, 2)
    assert.match(result.stderr, /HEAD does not match/)
  } finally { await cleanup(f) }
})

test('manifest is atomic, log hashes match, and no temp manifest remains', async () => {
  const f = await fixture()
  try {
    const result = run(f.repo, ['--task', 'atomic', '--evidence', f.evidence, '--', process.execPath, '-e', 'console.log("Tests  1 passed (1)")'])
    assert.equal(result.status, 0, result.stderr)
    const m = await manifest(f.evidence)
    const bytes = await readFile(join(f.evidence, 'stdout.log'))
    assert.equal(createHash('sha256').update(bytes).digest('hex'), m.logs.stdout.sha256)
    assert.equal(existsSync(join(f.evidence, 'manifest.json.tmp')), false)
  } finally { await cleanup(f) }
})
