#!/usr/bin/env node
/**
 * verify-v0: isolated evidence/manifest pilot for BrewMate #138.
 * No runtime, CI, product or data changes. Node built-ins only.
 *
 * A wrapped command's zero exit code is not proof that tests passed:
 * unparseable counts become COMMAND_OK. Skips are reported separately.
 */
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  closeSync, createWriteStream, existsSync, fsyncSync, lstatSync, mkdirSync,
  openSync, readFileSync, readlinkSync, renameSync, writeSync,
} from 'node:fs'
import { release, tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'

class PilotError extends Error {
  constructor(message, exitCode = 2, outcome = 'PREFLIGHT') {
    super(message)
    this.exitCode = exitCode
    this.outcome = outcome
  }
}

function parseArgs(argv) {
  const opts = {
    task: null, base: null, evidence: null, expectedHead: null, expectedTree: null,
    timeoutMs: 0, allowUntracked: false, allowTempEvidence: false,
    requireNoSkips: false, command: [],
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--') { opts.command = argv.slice(i + 1); break }
    if (arg === '--allow-untracked') { opts.allowUntracked = true; continue }
    if (arg === '--allow-temp-evidence') { opts.allowTempEvidence = true; continue }
    if (arg === '--require-no-skips') { opts.requireNoSkips = true; continue }
    const value = () => {
      const next = argv[++i]
      if (next === undefined) throw new PilotError(`Missing value for ${arg}`)
      return next
    }
    if (arg === '--task') opts.task = value()
    else if (arg === '--base') opts.base = value()
    else if (arg === '--evidence') opts.evidence = value()
    else if (arg === '--expected-head') opts.expectedHead = value()
    else if (arg === '--expected-tree') opts.expectedTree = value()
    else if (arg === '--timeout-ms') {
      opts.timeoutMs = Number(value())
      if (!Number.isSafeInteger(opts.timeoutMs) || opts.timeoutMs < 0) throw new PilotError('Invalid --timeout-ms')
    } else throw new PilotError(`Unknown option ${arg}`)
  }
  if (!opts.task || !opts.evidence || opts.command.length === 0) {
    throw new PilotError('Usage: verify.mjs --task <name> --evidence <dir> [options] -- <command...>')
  }
  return opts
}

const runGit = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true })
function gitOut(cwd, args) {
  const result = runGit(cwd, args)
  if (result.status !== 0) throw new PilotError(`git ${args[0]} failed`)
  return result.stdout.trim()
}

const MAX_UNTRACKED_HASH_BYTES = 8 * 1024 * 1024

/* Hash paths and content, not just names: an allowed untracked file that
   changes during the run must not look unchanged. Oversized/non-regular
   entries are metadata-hashed and always require review. */
function untrackedEvidence(cwd, paths) {
  const sorted = [...paths].sort()
  const hash = createHash('sha256')
  let oversized = false
  for (const path of sorted) {
    const absolute = join(cwd, path)
    let stat
    try { stat = lstatSync(absolute) } catch { hash.update('missing\0' + path + '\0'); oversized = true; continue }
    if (stat.isSymbolicLink()) {
      hash.update('link\0' + path + '\0' + readlinkSync(absolute) + '\0')
      // A stable link path cannot establish that its target stayed unchanged.
      // Do not follow links outside the checkout; require review instead.
      oversized = true
    } else if (stat.isFile() && stat.size <= MAX_UNTRACKED_HASH_BYTES) {
      hash.update('file\0' + path + '\0' + stat.size + '\0')
      hash.update(readFileSync(absolute))
      hash.update('\0')
    } else {
      hash.update('other\0' + path + '\0' + stat.size + '\0' + stat.mtimeMs + '\0')
      oversized = true
    }
  }
  return { count: sorted.length, digest: hash.digest('hex'), oversized }
}

function statusOf(cwd) {
  const result = spawnSync('git', ['status', '--porcelain=v1', '-z', '--untracked-files=all'], {
    cwd, windowsHide: true,
  })
  if (result.status !== 0) throw new PilotError('git status failed')
  const parts = result.stdout.toString('utf8').split('\0').filter(Boolean)
  const tracked = []
  const untracked = []
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i]
    const code = entry.slice(0, 2)
    const path = entry.slice(3)
    if (code === '??') { untracked.push(path); continue }
    tracked.push(path)
    if (code[0] === 'R' || code[0] === 'C') tracked.push(parts[++i] ?? '')
  }
  return { tracked, untracked, untrackedEvidence: untrackedEvidence(cwd, untracked) }
}

function preflight(opts, cwd) {
  const root = gitOut(cwd, ['rev-parse', '--show-toplevel'])
  const head = gitOut(cwd, ['rev-parse', 'HEAD'])
  const tree = gitOut(cwd, ['rev-parse', 'HEAD^{tree}'])
  if (opts.expectedHead && head !== opts.expectedHead) throw new PilotError('HEAD does not match --expected-head')
  if (opts.expectedTree && tree !== opts.expectedTree) throw new PilotError('tree does not match --expected-tree')
  if (opts.base) {
    const ancestor = runGit(cwd, ['merge-base', '--is-ancestor', opts.base, head])
    if (ancestor.status !== 0) throw new PilotError('--base is not an ancestor of HEAD')
  }
  const status = statusOf(cwd)
  if (status.tracked.length) throw new PilotError('Tracked working tree is dirty')
  if (status.untracked.length && !opts.allowUntracked) throw new PilotError('Untracked files present; pass --allow-untracked to record them')

  const evidence = resolve(opts.evidence)
  const insideRepo = relative(root, evidence)
  if (insideRepo === '' || (!insideRepo.startsWith('..') && !isAbsolute(insideRepo))) {
    throw new PilotError('Evidence directory must be outside the repository')
  }
  const inTemp = relative(resolve(tmpdir()), evidence)
  if ((inTemp === '' || (!inTemp.startsWith('..') && !isAbsolute(inTemp))) && !opts.allowTempEvidence) {
    throw new PilotError('Evidence directory is under the system temp dir; choose a durable directory or pass --allow-temp-evidence')
  }
  mkdirSync(evidence, { recursive: true })
  if (existsSync(join(evidence, 'manifest.json'))) throw new PilotError('Evidence manifest already exists; choose a new directory')
  return { root, head, tree, status, evidence }
}

function parseCounts(text) {
  let match = /Tests\s+(\d+)\s+passed(?:\s*\|\s*(\d+)\s*skipped)?(?:\s*\|\s*(\d+)\s*failed)?/i.exec(text)
  if (match) return { passed: +match[1], skipped: +(match[2] ?? 0), failed: +(match[3] ?? 0), source: 'vitest' }
  match = /# pass (\d+)[\s\S]*?# fail (\d+)[\s\S]*?# skipped (\d+)/.exec(text)
  if (match) return { passed: +match[1], failed: +match[2], skipped: +match[3], source: 'node-test' }
  match = /^\s*(\d+) passed(?:\s*\([^)]*\))?\s*$/m.exec(text)
  if (match) {
    const failed = /^\s*(\d+) failed\s*$/m.exec(text)
    const skipped = /^\s*(\d+) skipped\s*$/m.exec(text)
    return { passed: +match[1], failed: +(failed?.[1] ?? 0), skipped: +(skipped?.[1] ?? 0), source: 'playwright' }
  }
  return null
}

function outcomeFor(exitCode, counts, requireNoSkips) {
  if (exitCode !== 0) return { outcome: 'FAIL', requiresReview: false }
  if (!counts || counts.passed + counts.failed + counts.skipped === 0) return { outcome: 'COMMAND_OK', requiresReview: true }
  if (counts.failed > 0) return { outcome: 'FAIL', requiresReview: false }
  if (counts.skipped > 0) return { outcome: 'PASS_WITH_SKIPS', requiresReview: true, blockedBySkips: requireNoSkips }
  return { outcome: 'PASS', requiresReview: false }
}

function writeManifest(evidence, manifest) {
  const target = join(evidence, 'manifest.json')
  const temp = join(evidence, 'manifest.json.tmp')
  const fd = openSync(temp, 'wx')
  try {
    writeSync(fd, JSON.stringify(manifest, null, 2) + '\n')
    fsyncSync(fd)
  } finally { closeSync(fd) }
  renameSync(temp, target)
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  const cwd = process.cwd()
  const before = preflight(opts, cwd)
  const startedAt = new Date().toISOString()
  const start = process.hrtime.bigint()
  const stdoutPath = join(before.evidence, 'stdout.log')
  const stderrPath = join(before.evidence, 'stderr.log')
  const outStream = createWriteStream(stdoutPath, { flags: 'wx' })
  const errStream = createWriteStream(stderrPath, { flags: 'wx' })
  const outHash = createHash('sha256')
  const errHash = createHash('sha256')
  let outBytes = 0
  let errBytes = 0
  let timedOut = false
  let spawnError = null
  let timer

  const child = spawn(opts.command[0], opts.command.slice(1), {
    cwd, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout?.on('data', chunk => { outBytes += chunk.length; outHash.update(chunk); outStream.write(chunk) })
  child.stderr?.on('data', chunk => { errBytes += chunk.length; errHash.update(chunk); errStream.write(chunk) })
  child.on('error', error => { spawnError = error })
  if (opts.timeoutMs > 0) timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, opts.timeoutMs)

  const { code, signal } = await new Promise(resolve => child.on('close', (code, signal) => resolve({ code, signal })))
  if (timer) clearTimeout(timer)
  await Promise.all([
    new Promise(done => outStream.end(done)),
    new Promise(done => errStream.end(done)),
  ])
  const durationMs = Number(process.hrtime.bigint() - start) / 1e6
  const endedAt = new Date().toISOString()

  const after = {
    head: gitOut(cwd, ['rev-parse', 'HEAD']),
    tree: gitOut(cwd, ['rev-parse', 'HEAD^{tree}']),
    status: statusOf(cwd),
  }
  const treeChanged = after.head !== before.head || after.tree !== before.tree ||
    after.status.tracked.length > 0

  const text = readFileSync(stdoutPath, 'utf8') + readFileSync(stderrPath, 'utf8')
  const counts = parseCounts(text)
  const baseOutcome = timedOut ? { outcome: 'BLOCKED', requiresReview: true }
    : spawnError ? { outcome: 'BLOCKED', requiresReview: true }
      : treeChanged ? { outcome: 'TREE_CHANGED', requiresReview: true }
        : signal ? { outcome: 'INCOMPLETE', requiresReview: true }
          : outcomeFor(code ?? 1, counts, opts.requireNoSkips)
  const baseExitCode = baseOutcome.outcome === 'BLOCKED' ? 3
    : baseOutcome.outcome === 'TREE_CHANGED' ? 2
      : baseOutcome.outcome === 'INCOMPLETE' ? 4
        : baseOutcome.outcome === 'FAIL' ? 1
          : baseOutcome.outcome === 'PASS_WITH_SKIPS' && opts.requireNoSkips ? 1
            : 0
  const untrackedChanged = after.status.untrackedEvidence.count !== before.status.untrackedEvidence.count ||
    after.status.untrackedEvidence.digest !== before.status.untrackedEvidence.digest
  const untrackedOversized = before.status.untrackedEvidence.oversized || after.status.untrackedEvidence.oversized
  const downgradeable = ['PASS', 'PASS_WITH_SKIPS', 'COMMAND_OK'].includes(baseOutcome.outcome)
  const finalOutcome = downgradeable && untrackedOversized ? 'UNTRACKED_UNVERIFIABLE'
    : downgradeable && untrackedChanged ? 'UNTRACKED_CHANGED' : baseOutcome.outcome
  const exitCode = finalOutcome === 'UNTRACKED_UNVERIFIABLE' ? 2 : baseExitCode
  const requiresReview = baseOutcome.requiresReview || untrackedOversized ||
    (opts.allowUntracked ? untrackedChanged : after.status.untracked.length > 0)
  const manifest = {
    manifestVersion: 1,
    task: opts.task,
    outcome: finalOutcome,
    requiresReview,
    git: {
      head: before.head, tree: before.tree, base: opts.base,
      expectedHead: opts.expectedHead, expectedTree: opts.expectedTree,
      dirtyTracked: false,
      untrackedBefore: {
        allowed: opts.allowUntracked, count: before.status.untrackedEvidence.count,
        contentSha256: before.status.untrackedEvidence.digest,
        oversized: before.status.untrackedEvidence.oversized,
      },
      headAfter: after.head, treeAfter: after.tree, treeChanged, untrackedChanged,
      untrackedAfter: {
        allowed: opts.allowUntracked, count: after.status.untrackedEvidence.count,
        contentSha256: after.status.untrackedEvidence.digest,
        oversized: after.status.untrackedEvidence.oversized,
      },
    },
    env: {
      node: process.version, platform: process.platform,
      arch: process.arch, release: release(),
    },
    command: { argv: opts.command, cwd: relative(before.root, cwd) || '.' },
    timing: { startedAt, endedAt, durationMs: Math.round(durationMs) },
    result: {
      exitCode, commandExitCode: code, signal, timedOut,
      blockedReason: timedOut ? 'TIMEOUT' : spawnError ? 'SPAWN_ERROR' : null,
      blockedBySkips: baseOutcome.blockedBySkips === true,
    },
    logs: {
      stdout: { file: 'stdout.log', bytes: outBytes, sha256: outHash.digest('hex') },
      stderr: { file: 'stderr.log', bytes: errBytes, sha256: errHash.digest('hex') },
    },
    checks: counts
      ? { executed: counts.passed + counts.failed + counts.skipped, ...counts }
      : { executed: null, passed: null, failed: null, skipped: null, source: 'unparsed' },
    exclusions: [],
    baselineFailures: [],
    artifacts: [],
  }
  try { writeManifest(before.evidence, manifest) }
  catch { throw new PilotError('Could not write manifest atomically', 4, 'INCOMPLETE') }

  process.exitCode = exitCode
  console.log(JSON.stringify({
    task: opts.task, outcome: manifest.outcome, exitCode,
    requiresReview: manifest.requiresReview, manifest: join(before.evidence, 'manifest.json'),
  }))
}

main().catch(error => {
  if (error instanceof PilotError) {
    console.error(`VERIFY ${error.outcome}: ${error.message}`)
    process.exitCode = error.exitCode
  } else {
    console.error('VERIFY INCOMPLETE: internal error')
    process.exitCode = 4
  }
})
