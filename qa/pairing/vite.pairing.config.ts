import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { defineConfig, mergeConfig, type Plugin } from 'vite'
import app from '../../vite.config'
import { createPairingService } from '../../server/pairing'
import { createPairingFileStore } from '../../server/pairingFileStore'
import { pairingHttp } from '../../server/pairingHttp'

const port = Number(process.env.BM_PAIRING_QA_PORT ?? 4191)
const origin = 'http://127.0.0.1:' + port
const SNAPSHOT_LIMIT = 8 * 1024 * 1024

/* QA-стенд QR-обмена: тот же сервис, HTTP-граница и файловое хранилище, что в
   тестах. Сессии лежат в отдельном временном каталоге запуска, удаляются при
   остановке стенда и подчиняются тем же TTL 24 часа и квоте, что в проверках. */
function loopbackPairingFixture(): Plugin {
  return {
    name: 'loopback-pairing-fixture',
    apply: 'serve',
    configureServer(server) {
      let clock = Date.now()
      const dir = mkdtempSync(join(tmpdir(), 'brewmate-pairing-qa-'))
      // Deterministic codes only for the loopback browser fixture. They are
      // neither production defaults nor issued to guests.
      const admissions = Object.fromEntries(Array.from({ length: 1024 }, (_, n) => [
        createHash('sha256').update((n + 1).toString(16).padStart(32, '0')).digest('hex'),
        { usedAt: null },
      ]))
      writeFileSync(join(dir, '.admissions.json'), JSON.stringify(admissions), { mode: 0o600 })
      const store = createPairingFileStore({ dir, now: () => clock })
      const sweep = () => { void store.sweep().catch(() => undefined) }
      sweep()
      // Периодическая очистка: TTL 24 часа не должен зависеть от перезапуска стенда.
      const timer = setInterval(sweep, 5 * 60_000)
      timer.unref()
      server.httpServer?.once('close', () => {
        clearInterval(timer)
        try { rmSync(dir, { recursive: true, force: true }) } catch { /* Windows может держать файл */ }
      })
      const service = createPairingService({ now: () => clock, store })
      const route = pairingHttp({ service, origin, maxBody: SNAPSHOT_LIMIT, rateLimit: 600 })
      server.middlewares.use(async (req, res, next) => {
        const requested = new URL(req.url ?? '/', origin)
        const pairing = requested.pathname.startsWith('/api/pairing/')
        const qaClock = requested.pathname === '/__qa/pairing/clock'
        if (!pairing && !qaClock) { next(); return }
        if (req.headers.host !== new URL(origin).host || req.socket.remoteAddress !== '127.0.0.1') {
          res.writeHead(403); res.end(); return
        }
        if (qaClock) {
          if (req.method !== 'POST') { res.writeHead(405); res.end(); return }
          const chunks: Buffer[] = []
          for await (const chunk of req.iterator({ destroyOnReturn: false })) chunks.push(chunk)
          try {
            const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { advanceMs?: unknown }
            if (typeof body.advanceMs === 'number' && Number.isFinite(body.advanceMs) && body.advanceMs >= 0) {
              clock += body.advanceMs
            }
          } catch { res.writeHead(400); res.end(); return }
          res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
          res.end(JSON.stringify({ now: clock })); return
        }
        if (requested.search) { res.writeHead(404); res.end(); return }
        try {
          const headers = new Headers()
          for (const [name, value] of Object.entries(req.headers)) if (typeof value === 'string') headers.set(name, value)
          const chunks: Buffer[] = []
          let total = 0
          if (req.method !== 'GET') for await (const chunk of req.iterator({ destroyOnReturn: false })) {
            total += chunk.length
            if (total > SNAPSHOT_LIMIT + 1024) { req.resume(); res.writeHead(413); res.end(); return }
            chunks.push(chunk)
          }
          const response = await route(new Request(origin + requested.pathname, {
            method: req.method ?? 'GET',
            headers,
            body: total ? Buffer.concat(chunks) : undefined,
          }))
          res.writeHead(response.status, Object.fromEntries(response.headers))
          res.end(await response.text())
        } catch { res.writeHead(503); res.end() }
      })
    },
  }
}

export default defineConfig(mergeConfig(app, {
  // Явная конфигурация стенда: без неё QR-обмен выключен.
  define: { 'import.meta.env.VITE_BM_PAIRING': JSON.stringify('1') },
  plugins: [loopbackPairingFixture()],
  server: { host: '127.0.0.1', port, strictPort: true },
}))
