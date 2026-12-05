import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { npmBuildInvocation } from './npmBuildInvocation.mjs'

if (process.platform !== 'win32') {
  throw new Error('This smoke check must run on Windows')
}

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const outputDir = mkdtempSync(join(tmpdir(), 'brewmate-pwa-windows-smoke-'))

try {
  const invocation = npmBuildInvocation(process.platform, outputDir, process.env.ComSpec, join(dirname(process.execPath), 'npm.cmd'))
  const result = spawnSync(invocation.command, invocation.args, {
    cwd: root,
    env: process.env,
    encoding: 'utf8',
    windowsHide: true,
    ...(invocation.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
  })

  if (result.stdout) process.stdout.write(result.stdout)
  if (result.stderr) process.stderr.write(result.stderr)
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`Windows PWA smoke build failed with exit code ${result.status}`)
  if (!existsSync(join(outputDir, 'sw.js'))) {
    throw new Error('Windows PWA smoke build did not emit sw.js')
  }
} finally {
  rmSync(outputDir, { recursive: true, force: true })
}
