import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const project = fileURLToPath(new URL('../', import.meta.url))
const runtime = join(project, 'experiments/paddle-runtime-v2')
const assets = resolve(process.env.BM_PADDLE_ASSETS ?? join(runtime, 'dist-app'))
const pinned = JSON.parse(readFileSync(join(project, 'src/ai/paddleRuntimeManifest.json'), 'utf8'))

function verify() {
  const manifest = JSON.parse(readFileSync(join(assets, 'manifest.json'), 'utf8'))
  const entries = Object.entries(pinned)
  if (Object.keys(manifest).length !== entries.length) throw new Error('Unknown OCR asset manifest')
  for (const [file, expected] of entries) {
    if (!/^(?:runtime\.js|NOTICE\.txt|(?:assets|models|wasm)\/[a-zA-Z0-9._-]+)$/u.test(file)) throw new Error('Invalid OCR asset path')
    const claimed = manifest[file]
    if (!claimed || claimed.bytes !== expected.bytes || claimed.sha256 !== expected.sha256) throw new Error('OCR manifest mismatch: ' + file)
    const bytes = readFileSync(join(assets, file))
    if (bytes.length !== expected.bytes || createHash('sha256').update(bytes).digest('hex') !== expected.sha256) throw new Error('OCR asset checksum mismatch: ' + file)
  }
  console.log('Verified pinned PaddleOCR assets.')
}

function run(command, args) {
  const result = spawnSync(command, args, { cwd: runtime, stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(command + ' failed: ' + result.status)
}

if (process.env.BM_PADDLE_ASSETS || existsSync(join(assets, 'manifest.json')) || process.argv.includes('--check')) {
  // User-supplied assets or a complete cache must match the reviewed pin.
  verify()
} else {
  // A fresh checkout obtains only pinned sources and weights. No account or
  // private data access; the nested lockfile is independent of the app.
  const python = process.platform === 'win32' ? 'python' : 'python3'
  run(python, ['prepare.py'])
  const npmArgs = ['ci', '--ignore-scripts', '--no-audit', '--no-fund']
  if (process.env.npm_execpath) run(process.execPath, [process.env.npm_execpath, ...npmArgs])
  else if (process.platform === 'win32') run(process.env.ComSpec || 'cmd.exe', ['/d', '/c', 'npm.cmd', ...npmArgs])
  else run('npm', npmArgs)
  run(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--config', 'vite.app.config.mjs'])
  run(python, ['finish.py'])
  verify()
}
