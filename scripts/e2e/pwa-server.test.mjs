import { afterEach, describe, expect, it } from 'vitest'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { delimiter, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const markerPath = join(root, 'public', '__brewmate-pwa-e2e-marker.js')
let tempDir

afterEach(() => {
  if (tempDir) rmSync(tempDir, { recursive: true, force: true })
  tempDir = undefined
})

describe('PWA E2E server shutdown', () => {
  it.skipIf(process.platform === 'win32')('cleans the owned marker when SIGTERM arrives during a blocking build', async () => {
    expect(existsSync(markerPath)).toBe(false)
    tempDir = mkdtempSync(join(tmpdir(), 'brewmate-fake-npm-'))
    const fakeNpmPath = join(tempDir, 'npm')
    writeFileSync(fakeNpmPath, `#!/bin/sh
out_dir=
previous=
for arg in "$@"; do
  if [ "$previous" = "--outDir" ]; then out_dir="$arg"; fi
  previous="$arg"
done
mkdir -p "$out_dir"
: > "$out_dir/sw.js"
sleep 0.5
`)
    chmodSync(fakeNpmPath, 0o755)

    const child = spawn(process.execPath, ['scripts/e2e/pwa-server.mjs'], {
      cwd: root,
      env: {
        ...process.env,
        PATH: `${tempDir}${delimiter}${process.env.PATH ?? ''}`,
      },
      stdio: 'ignore',
    })

    let markerIdentity
    try {
      const deadline = Date.now() + 5_000
      while (!existsSync(markerPath) && Date.now() < deadline) {
        if (child.exitCode !== null) throw new Error(`PWA server exited before marker creation: ${child.exitCode}`)
        await new Promise(resolveWait => setTimeout(resolveWait, 10))
      }
      expect(existsSync(markerPath)).toBe(true)
      const markerStat = statSync(markerPath, { bigint: true })
      markerIdentity = { dev: markerStat.dev, ino: markerStat.ino }

      child.kill('SIGTERM')
      const exit = await Promise.race([
        new Promise((resolveExit, rejectExit) => {
          child.once('error', rejectExit)
          child.once('exit', (code, signal) => resolveExit({ code, signal }))
        }),
        new Promise((_, rejectTimeout) => setTimeout(() => rejectTimeout(new Error('Timed out waiting for PWA server shutdown')), 8_000)),
      ])
      expect(exit).toMatchObject({ code: 0 })
      expect(existsSync(markerPath)).toBe(false)
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      if (existsSync(markerPath) && markerIdentity) {
        const current = statSync(markerPath, { bigint: true })
        if (current.dev === markerIdentity.dev && current.ino === markerIdentity.ino) rmSync(markerPath)
      }
    }
  })
  it.skipIf(process.platform === 'win32')('does not disturb an occupied port and removes its own build outputs', async () => {
    expect(existsSync(markerPath)).toBe(false)
    tempDir = mkdtempSync(join(tmpdir(), 'brewmate-fake-npm-bind-'))
    const fakeNpmPath = join(tempDir, 'npm')
    const witness = join(tempDir, 'outputs.txt')
    writeFileSync(fakeNpmPath, `#!/bin/sh
out_dir=
previous=
for arg in "$@"; do
  if [ "$previous" = "--outDir" ]; then out_dir="$arg"; fi
  previous="$arg"
done
mkdir -p "$out_dir"
: > "$out_dir/sw.js"
printf '%s\\n' "$out_dir" >> "$BM_FAKE_BUILD_WITNESS"
`)
    chmodSync(fakeNpmPath, 0o755)
    const occupied = createServer()
    await new Promise((resolveListen, rejectListen) => {
      occupied.once('error', rejectListen)
      occupied.listen(0, '127.0.0.1', resolveListen)
    })
    const port = occupied.address().port
    const child = spawn(process.execPath, ['scripts/e2e/pwa-server.mjs', `--port=${port}`], {
      cwd: root,
      env: { ...process.env, PATH: `${tempDir}${delimiter}${process.env.PATH ?? ''}`, BM_FAKE_BUILD_WITNESS: witness },
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    let error = ''
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', chunk => { error += chunk })
    let timeout
    try {
      const exit = await Promise.race([
        new Promise((resolveExit, rejectExit) => {
          child.once('error', rejectExit)
          child.once('close', (code, signal) => resolveExit({ code, signal }))
        }),
        new Promise((_, rejectTimeout) => { timeout = setTimeout(() => rejectTimeout(new Error('Timed out waiting for occupied-port exit')), 8_000) }),
      ])
      expect(exit).toMatchObject({ code: 1, signal: null })
      expect(error).toContain('EADDRINUSE')
      expect(occupied.listening).toBe(true)
      expect(occupied.address().port).toBe(port)
      const outputs = readFileSync(witness, 'utf8').trim().split('\n')
      expect(outputs).toHaveLength(2)
      expect(outputs.map(path => path.endsWith('/v1') || path.endsWith('/v2'))).toEqual([true, true])
      expect(outputs.every(path => !existsSync(path))).toBe(true)
      expect(existsSync(resolve(outputs[0], '..'))).toBe(false)
      expect(existsSync(markerPath)).toBe(false)
    } finally {
      clearTimeout(timeout)
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      await new Promise(resolveClose => occupied.close(resolveClose))
    }
  })
})
