import http from 'node:http'
import { readFile } from 'node:fs/promises'
import { dirname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripTypeScriptTypes } from 'node:module'

const root = dirname(fileURLToPath(import.meta.url))
const port = Number(process.env.BAG_PILOT_PORT ?? 43150)
if (port !== 43150) throw new Error('The synthetic lab guard requires 127.0.0.1:43150')

const allow = new Map([
  ['/', 'index.html'],
  ['/experiments/bag-pilot/index.html', 'index.html'],
  ['/experiments/bag-pilot/app.css', 'app.css'],
  ['/experiments/bag-pilot/app.mjs', 'app.mjs'],
  ['/sw.mjs', 'sw.mjs'],
  ['/experiments/bag-pilot/labModel', 'labModel.ts'],
  ['/experiments/bag-pilot/labModel.ts', 'labModel.ts'],
  ['/experiments/bag-pilot/labPure', 'labPure.ts'],
  ['/experiments/bag-pilot/labPure.ts', 'labPure.ts'],
  ['/experiments/bag-recovery/bagRecovery', '../bag-recovery/bagRecovery.ts'],
  ['/experiments/bag-recovery/bagRecovery.ts', '../bag-recovery/bagRecovery.ts'],
  ['/src/beans/bagInventory', '../../src/beans/bagInventory.ts'],
  ['/src/beans/bagInventory.ts', '../../src/beans/bagInventory.ts'],
])

const csp = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self'",
  "manifest-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ')

const server = http.createServer(async (req, res) => {
  try {
    if (req.method !== 'GET') {
      res.writeHead(405, { Allow: 'GET' })
      res.end()
      return
    }
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1:43150').pathname
    const mapped = allow.get(pathname)
    if (!mapped) {
      res.writeHead(404, { 'Content-Security-Policy': csp, 'X-Content-Type-Options': 'nosniff' })
      res.end()
      return
    }
    const file = normalize(join(root, mapped))
    let body = await readFile(file, 'utf8')
    const isTs = mapped.endsWith('.ts')
    if (isTs) body = stripTypeScriptTypes(body)
    const contentType = mapped.endsWith('.html')
      ? 'text/html; charset=utf-8'
      : mapped.endsWith('.css')
        ? 'text/css; charset=utf-8'
        : 'text/javascript; charset=utf-8'
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'no-cache',
      'Content-Security-Policy': csp,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      ...(pathname === '/sw.mjs' ? { 'Service-Worker-Allowed': '/' } : {}),
    })
    res.end(body)
  } catch (error) {
    console.error(error)
    if (!res.headersSent) res.writeHead(500, { 'Content-Security-Policy': csp })
    res.end()
  }
})

server.listen(43150, '127.0.0.1', () => {
  console.log('Synthetic bag-lab pilot only: http://127.0.0.1:43150')
})

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)))
}
