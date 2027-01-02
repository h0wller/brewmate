#!/usr/bin/env node
/**
 * Paired A/B measurement for verify-v0 (#138). Runs three comparable Vitest
 * files, three repetitions per arm, alternating AB/BA/AB. No production or CI
 * changes. A is the current manual handoff; B is verify-v0.
 */
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const root = process.cwd()
const git = args => {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true })
  if (result.status !== 0) throw new Error('git ' + args.join(' ') + ' failed')
  return result.stdout.trim()
}
const base = process.argv[2] ?? '1f6cd041c9def96f5dd995e23ef31d37031f74fc'
const sha = git(['rev-parse', 'HEAD'])
const tree = git(['rev-parse', 'HEAD^{tree}'])
const tasks = [
  'src/brewlog/compare.test.ts',
  'src/brewlog/series.test.ts',
  'src/brewlog/provenance.test.ts',
]
const evidenceRoot = join(homedir(), '.brewmate-verify-evidence', '138')
mkdirSync(evidenceRoot, { recursive: true })
const runId = new Date().toISOString().replace(/[:.]/g, '-')
const vitest = join(root, 'node_modules', 'vitest', 'vitest.mjs')
const verify = join(root, 'experiments', 'verify-v0', 'verify.mjs')

const run = (argv, cwd) => new Promise(resolve => {
  const start = process.hrtime.bigint()
  const child = spawn(argv[0], argv.slice(1), { cwd, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', chunk => { stdout += chunk })
  child.stderr.on('data', chunk => { stderr += chunk })
  child.on('close', (code, signal) => {
    const durationMs = Number(process.hrtime.bigint() - start) / 1e6
    resolve({ argv, code, signal, stdout, stderr, durationMs })
  })
})

const counts = text => {
  const m = /Tests\s+(\d+)\s+passed(?:\s*\|\s*(\d+)\s*skipped)?(?:\s*\|\s*(\d+)\s*failed)?/i.exec(text)
  return m ? { passed: +m[1], skipped: +(m[2] ?? 0), failed: +(m[3] ?? 0) } : null
}

async function warmUp(task) {
  await run([process.execPath, vitest, 'run', task], root)
}

async function armA(task, rep) {
  const dir = join(evidenceRoot, `manual-${runId}-${task.replaceAll('/', '-')}-${rep}`)
  mkdirSync(dir, { recursive: true })
  const result = await run([process.execPath, vitest, 'run', task], root)
  const parsed = counts(result.stdout + result.stderr)
  const handoff = {
    head: sha, tree, task, argv: result.argv, commandExitCode: result.code,
    counts: parsed, durationMs: Math.round(result.durationMs),
    note: 'Manual evidence: no log hashes, no before/after tree check, no atomic manifest.',
  }
  writeFileSync(join(dir, 'handoff.json'), JSON.stringify(handoff, null, 2) + '\n')
  writeFileSync(join(dir, 'stdout.log'), result.stdout)
  writeFileSync(join(dir, 'stderr.log'), result.stderr)
  return { task, rep, arm: 'A', durationMs: result.durationMs, exitCode: result.code, outcome: parsed ? 'PASS_OR_SKIP_PARSED' : 'COMMAND_OK', evidence: dir }
}

async function armB(task, rep) {
  const dir = join(evidenceRoot, `verify-${runId}-${task.replaceAll('/', '-')}-${rep}`)
  const result = await run([
    process.execPath, verify,
    '--task', `138-${task.replaceAll('/', '-')}-${rep}`,
    '--base', base, '--expected-head', sha, '--expected-tree', tree,
    '--allow-untracked', '--evidence', dir,
    '--', process.execPath, vitest, 'run', task,
  ], root)
  let outcome = 'INCOMPLETE'
  try {
    const manifest = JSON.parse((await import('node:fs')).readFileSync(join(dir, 'manifest.json'), 'utf8'))
    outcome = manifest.outcome
  } catch { /* leave INCOMPLETE */ }
  return { task, rep, arm: 'B', durationMs: result.durationMs, exitCode: result.code, outcome, evidence: dir }
}

for (const task of tasks) await warmUp(task)
const rows = []
for (const task of tasks) {
  for (let rep = 1; rep <= 3; rep++) {
    const order = rep % 2 === 1 ? ['A', 'B'] : ['B', 'A']
    for (const arm of order) rows.push(arm === 'A' ? await armA(task, rep) : await armB(task, rep))
  }
}
const median = values => {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}
const summary = tasks.map(task => {
  const a = rows.filter(row => row.task === task && row.arm === 'A').map(row => row.durationMs)
  const b = rows.filter(row => row.task === task && row.arm === 'B').map(row => row.durationMs)
  return {
    task, A_medianMs: Math.round(median(a)), B_medianMs: Math.round(median(b)),
    deltaMs: Math.round(median(b) - median(a)),
    deltaPct: Math.round(((median(b) - median(a)) / median(a)) * 1000) / 10,
  }
})
const invalidB = rows.filter(row => row.arm === 'B' && !['PASS', 'PASS_WITH_SKIPS', 'COMMAND_OK'].includes(row.outcome))
const output = {
  sha, tree, base, node: process.version,
  order: 'per task, repetitions 1..3: AB, BA, AB',
  rows, summary, valid: invalidB.length === 0,
  note: 'Descriptive paired pilot only; n=3 tasks x 3 repetitions. No significance claim.',
}
const outputPath = join(evidenceRoot, `measurements-${runId}.json`)
writeFileSync(outputPath, JSON.stringify(output, null, 2) + '\n')
console.log(JSON.stringify({ valid: output.valid, summary, evidence: outputPath }, null, 2))
if (invalidB.length) {
  console.error('INVALID: verify arm did not complete: ' + JSON.stringify(invalidB.map(row => ({ task: row.task, rep: row.rep, outcome: row.outcome }))))
  process.exitCode = 1
}
