import { createServer } from 'node:http'
import { readFileSync, existsSync, statSync } from 'node:fs'
import { resolve, extname, sep } from 'node:path'
import { createHash } from 'node:crypto'

const roots = { candidate: resolve(process.env.QA_CANDIDATE_DIST), legacy: resolve(process.env.QA_LEGACY_DIST) }
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2' }
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const manifests = Object.fromEntries(Object.entries(roots).map(([name, root]) => {
  const html = readFileSync(resolve(root, 'index.html'), 'utf8')
  const entry = html.match(/<script[^>]+src="([^"]+\.js)"[^>]*>/)?.[1]
  if (!entry) throw new Error('Missing entry: ' + name)
  return [name, { entry, sha256: hash(readFileSync(resolve(root, '.' + entry))) }]
}))
if (manifests.legacy.sha256 === manifests.candidate.sha256) throw new Error('Builds unexpectedly identical')
console.log('QA232_BUILDS', JSON.stringify(manifests))
createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1:4173')
  const send = (status, body, type) => {
    res.writeHead(status, {'content-type': type, 'cache-control': 'no-store'})
    res.end(req.method === 'HEAD' ? undefined : body)
  }
  if (url.pathname === '/__e2e/health') return send(200, JSON.stringify(manifests), 'application/json')
  if (url.pathname === '/') {
    const root = roots[url.searchParams.get('build')]
    if (!root) return send(404, 'Explicit build required', 'text/plain')
    return send(200, readFileSync(resolve(root, 'index.html')), 'text/html')
  }
  for (const root of Object.values(roots)) {
    const file = resolve(root, '.' + url.pathname)
    if (!file.startsWith(root + sep) || !existsSync(file) || !statSync(file).isFile()) continue
    return send(200, readFileSync(file), types[extname(file)] ?? 'application/octet-stream')
  }
  return send(404, 'Not found', 'text/plain')
}).listen(4173, '127.0.0.1')
