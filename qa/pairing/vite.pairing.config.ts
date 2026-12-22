import { defineConfig, mergeConfig, type Plugin } from 'vite'
import app from '../../vite.config'
import { createPairingService, type PairingRecord } from '../../server/pairing'
import { pairingHttp } from '../../server/pairingHttp'

const port = Number(process.env.BM_PAIRING_QA_PORT ?? 4191)
const origin = 'http://127.0.0.1:' + port
const SNAPSHOT_LIMIT = 8 * 1024 * 1024

/* QA-стенд QR-обмена: тот же сервис и HTTP-граница, что в тестах, но в памяти
   процесса Vite. Реле временное: при остановке стенда данные исчезают. */
function loopbackPairingFixture(): Plugin {
  return {
    name: 'loopback-pairing-fixture',
    apply: 'serve',
    configureServer(server) {
      let clock = Date.now()
      const storage = new Map<string, { version: number; state: PairingRecord }>()
      const service = createPairingService({
        now: () => clock,
        store: {
          read: async id => structuredClone(storage.get(id) ?? null),
          create: async (id, state) => {
            // Стенд живёт весь прогон: убираем истёкшие сессии, чтобы их накопление
            // не блокировало создание новых (как TTL в реальном хранилище).
            for (const [key, row] of storage) if (row.state.expiresAt <= clock) storage.delete(key)
            if (storage.size >= 256 || storage.has(id)) return false
            storage.set(id, { version: 0, state: structuredClone(state) })
            return true
          },
          replace: async (id, version, state) => {
            if (storage.get(id)?.version !== version) return false
            storage.set(id, { version: version + 1, state: structuredClone(state) })
            return true
          },
        },
      })
      const route = pairingHttp({ service, origin, maxBody: SNAPSHOT_LIMIT })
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
  plugins: [loopbackPairingFixture()],
  server: { host: '127.0.0.1', port, strictPort: true },
}))
