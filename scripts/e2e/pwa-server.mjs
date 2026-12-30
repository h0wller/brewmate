import { createServer } from 'node:http'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { createReadStream } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, extname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createOwnedMarkerFile } from './ownedMarkerFile.mjs'
import { npmBuildInvocation } from './npmBuildInvocation.mjs'
import { serverPwaPort, pwaOrigin } from './pwaPort.mjs'

const port = serverPwaPort(process.argv.slice(2))
const origin = pwaOrigin(port)

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const publicDir = join(root, 'public')
const markerPath = join(publicDir, '__brewmate-pwa-e2e-marker.js')
const markerFile = createOwnedMarkerFile(markerPath)
const outputRoot = mkdtempSync(join(tmpdir(), 'brewmate-pwa-e2e-'))
const roots = {
  v1: join(outputRoot, 'v1'),
  v2: join(outputRoot, 'v2'),
}
let currentVersion = 'v1'
let server

function build(version) {
  markerFile.write(`globalThis.__BREWMATE_PWA_E2E_BUILD__ = ${JSON.stringify(version)};\n`)
  const invocation = npmBuildInvocation(process.platform, roots[version], process.env.ComSpec, join(dirname(process.execPath), 'npm.cmd'))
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
  if (result.status !== 0) throw new Error(`Build ${version} failed with exit code ${result.status}`)
  if (!existsSync(join(roots[version], 'sw.js'))) {
    throw new Error(`Vite PWA did not emit sw.js for ${version}`)
  }
}

function send(res, status, body, contentType = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'content-type': contentType, 'cache-control': 'no-store' })
  res.end(body)
}

function contentType(path) {
  switch (extname(path)) {
    case '.html': return 'text/html; charset=utf-8'
    case '.js':
    case '.mjs': return 'text/javascript; charset=utf-8'
    case '.wasm': return 'application/wasm'
    case '.css': return 'text/css; charset=utf-8'
    case '.json': return 'application/json; charset=utf-8'
    case '.webmanifest': return 'application/manifest+json; charset=utf-8'
    case '.svg': return 'image/svg+xml'
    case '.png': return 'image/png'
    case '.ico': return 'image/x-icon'
    case '.woff2': return 'font/woff2'
    default: return 'application/octet-stream'
  }
}

function readBody(req) {
  return new Promise((resolveBody, reject) => {
    let body = ''
    req.setEncoding('utf8')
    req.on('data', chunk => {
      body += chunk
      if (body.length > 1024) reject(new Error('Request body too large'))
    })
    req.on('end', () => resolveBody(body))
    req.on('error', reject)
  })
}

async function handle(req, res) {
  const url = new URL(req.url ?? '/', origin)
  if (url.pathname === '/__e2e/health') {
    return send(res, 200, JSON.stringify({ ok: true, version: currentVersion }))
  }
  if (url.pathname === '/__e2e/switch' && req.method === 'POST') {
    try {
      const body = JSON.parse(await readBody(req))
      if (body.version !== 'v1' && body.version !== 'v2') {
        return send(res, 400, JSON.stringify({ error: 'unknown-version' }))
      }
      currentVersion = body.version
      return send(res, 200, JSON.stringify({ ok: true, version: currentVersion }))
    } catch {
      return send(res, 400, JSON.stringify({ error: 'invalid-request' }))
    }
  }

  let pathname
  try {
    pathname = decodeURIComponent(url.pathname)
  } catch {
    return send(res, 400, 'Bad request', 'text/plain; charset=utf-8')
  }

  const rootForRequest = roots[currentVersion]
  const relativePath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '')
  let filePath = resolve(rootForRequest, relativePath)
  if (filePath !== rootForRequest && !filePath.startsWith(rootForRequest + sep)) {
    return send(res, 403, 'Forbidden', 'text/plain; charset=utf-8')
  }

  try {
    if (statSync(filePath).isDirectory()) filePath = join(filePath, 'index.html')
    const stat = statSync(filePath)
    if (!stat.isFile()) throw new Error('not a file')
    res.writeHead(200, {
      'content-type': contentType(filePath),
      'content-length': stat.size,
      'cache-control': pathname === '/sw.js' || pathname.startsWith('/workbox-')
        ? 'no-cache, no-store, must-revalidate'
        : 'no-cache',
      ...(pathname === '/sw.js' ? { 'service-worker-allowed': '/' } : {}),
    })
    if (req.method === 'HEAD') return res.end()
    createReadStream(filePath).pipe(res)
  } catch {
    if (req.headers.accept?.includes('text/html')) {
      const indexPath = join(rootForRequest, 'index.html')
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' })
      if (req.method === 'HEAD') return res.end()
      return createReadStream(indexPath).pipe(res)
    }
    return send(res, 404, 'Not found', 'text/plain; charset=utf-8')
  }
}

let shutdownStarted = false

function cleanupOutput() {
  markerFile.cleanup()
  rmSync(outputRoot, { recursive: true, force: true })
}

function shutdown() {
  if (shutdownStarted) return
  shutdownStarted = true

  // This handler is registered before synchronous builds. If a signal arrived
  // during spawnSync(), Node runs it as soon as the event loop resumes.
  if (!server?.listening) {
    cleanupOutput()
    process.exit(0)
    return
  }

  const forceExit = setTimeout(() => {
    cleanupOutput()
    process.exit(0)
  }, 3_000)
  forceExit.unref()

  server.close(() => {
    clearTimeout(forceExit)
    cleanupOutput()
    process.exit(0)
  })
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

try {
  if (!existsSync(publicDir)) throw new Error('public directory is missing')
  if (existsSync(markerPath)) throw new Error('Refusing to overwrite an existing E2E marker')
  build('v1')
  build('v2')
} catch (error) {
  rmSync(outputRoot, { recursive: true, force: true })
  throw error
} finally {
  markerFile.cleanup()
}

server = createServer((req, res) => { void handle(req, res) })
server.once('error', error => {
  cleanupOutput()
  console.error(error.message)
  process.exitCode = 1
})
server.listen(port, '127.0.0.1', () => {
  process.stdout.write(`BrewMate PWA E2E server ready at ${origin} (active ${currentVersion})\n`)
})
