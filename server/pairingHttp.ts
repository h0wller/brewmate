import { isIP } from 'node:net'
import type { createPairingService } from './pairing.js'

type PairingService = ReturnType<typeof createPairingService>

const reply = (status: number, body: unknown) => Response.json(body, {
  status, headers: { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' },
})

const bearer = (request: Request) =>
  request.headers.get('authorization')?.match(/^Bearer ([a-f0-9]{32})$/)?.[1]

async function readJson(request: Request, limit: number): Promise<{ ok: true; value: unknown } | { ok: false; tooLarge?: boolean }> {
  if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json' || !request.body) return { ok: false }
  const reader = request.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0
  let text = ''
  try {
    while (true) {
      const data = await reader.read()
      if (data.done) break
      bytes += data.value.byteLength
      if (bytes > limit) { await reader.cancel(); return { ok: false, tooLarge: true } }
      text += decoder.decode(data.value, { stream: true })
    }
    text += decoder.decode()
    return { ok: true, value: JSON.parse(text) as unknown }
  } catch {
    return { ok: false }
  }
}

async function discard(request: Request, limit: number): Promise<boolean> {
  if (!request.body) return true
  const declared = request.headers.get('content-length')
  if (declared !== null && Number(declared) > limit) { await request.body.cancel(); return false }
  const reader = request.body.getReader()
  let bytes = 0
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) return true
      bytes += chunk.value.byteLength
      if (bytes > limit) { await reader.cancel(); return false }
    }
  } catch { return false }
}

const bodyError = (result: { ok: false; tooLarge?: boolean }, tooLargeCode = 'snapshot-too-large') =>
  reply(result.tooLarge ? 413 : 400, { code: result.tooLarge ? tooLargeCode : 'invalid-json' })

/** Not registered in production. The deployment supplies an explicit origin and transport. */
const CONTROL_BODY = 16 * 1024
const MAX_CLIENT_BUCKETS = 1024
const OVERFLOW_CLIENT = '\0overflow'

export function pairingHttp({
  service, origin, maxBody = 8 * 1024 * 1024, now = Date.now,
  rateLimit = 120, rateWindowMs = 60_000, trustProxyHeaders = false,
}: {
  service: PairingService
  origin: string
  maxBody?: number
  now?: () => number
  /** Запросов на клиента за окно; защита relay от флуда публикациями и чтениями. */
  rateLimit?: number
  rateWindowMs?: number
  /** Доверять IP-заголовкам можно только за прокси, который их перезаписывает (Vercel). */
  trustProxyHeaders?: boolean
}) {
  const buckets = new Map<string, { start: number; count: number }>()
  // Vercel перезаписывает X-Real-IP/X-Forwarded-For адресом клиента; в loopback один 'local'.
  const clientKey = (request: Request) => {
    if (!trustProxyHeaders) return 'local'
    const candidate = request.headers.get('x-real-ip')?.trim()
      || request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
    return candidate && isIP(candidate) ? candidate : 'local'
  }
  const rateLimited = (request: Request): Response | null => {
    const time = now()
    let client = clientKey(request)
    // Лимит общий на клиента, а не на произвольный id сессии. Активные корзины не
    // вытесняются: новые клиенты сверх предела делят одну overflow-корзину.
    if (!buckets.has(client) && buckets.size >= MAX_CLIENT_BUCKETS - 1) {
      for (const [key, value] of buckets) {
        if (time - value.start >= rateWindowMs) buckets.delete(key)
      }
      if (!buckets.has(client) && buckets.size >= MAX_CLIENT_BUCKETS - 1) client = OVERFLOW_CLIENT
    }
    const bucket = buckets.get(client)
    if (!bucket || time - bucket.start >= rateWindowMs) {
      buckets.set(client, { start: time, count: 1 })
      return null
    }
    bucket.count += 1
    if (bucket.count <= rateLimit) return null
    return Response.json({ code: 'rate-limited' }, {
      status: 429,
      headers: {
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
        'retry-after': String(Math.max(1, Math.ceil((bucket.start + rateWindowMs - time) / 1000))),
      },
    })
  }

  const validated = new URL(origin)
  if (validated.origin !== origin || (validated.protocol !== 'https:' &&
      !(validated.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(validated.hostname))))
    throw new Error('Expected the canonical app origin.')

  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url)
    if (url.origin !== origin || url.search) return reply(404, { code: 'not-found' })

    if (url.pathname === '/api/pairing/sessions') {
      const limited = rateLimited(request)
      if (limited) return limited
      if (request.method !== 'POST') return reply(405, { code: 'method-not-allowed' })
      if (request.headers.get('origin') !== origin) return reply(403, { code: 'origin-rejected' })
      const key = bearer(request)
      if (!key) return reply(403, { code: 'key-required' })
      const body = await readJson(request, maxBody)
      if (!body.ok) return bodyError(body)
      // Одноразовый серверный допуск выдаётся только ведущему (хосту); гость получает только QR.
      const admission = request.headers.get('x-pairing-admission')?.trim() ?? ''
      if (!/^[a-f0-9]{32}$/.test(admission)) return reply(403, { code: 'admission-required' })
      const result = await service.publish(key, admission, body.value)
      return reply(result.status, result.body)
    }

    const match = url.pathname.match(/^\/api\/pairing\/sessions\/([a-f0-9]{32})(?:\/(qr|preview|claim|revoke|status|done))?$/)
    if (!match) return reply(404, { code: 'not-found' })
    const [, id, action] = match
    const limited = rateLimited(request)
    if (limited) return limited

    if (!action) {
      if (request.method === 'GET') {
        const key = bearer(request)
        if (!key) return reply(403, { code: 'key-required' })
        const result = await service.read(id, key)
        return reply(result.status, result.body)
      }
      if (request.method === 'PATCH') {
        if (request.headers.get('origin') !== origin) return reply(403, { code: 'origin-rejected' })
        const key = bearer(request)
        if (!key) return reply(403, { code: 'key-required' })
        const body = await readJson(request, maxBody)
        if (!body.ok) return bodyError(body)
        const result = await service.update(id, key, body.value, request.headers.get('x-pair-expected-updated-at'))
        return reply(result.status, result.body)
      }
      return reply(405, { code: 'method-not-allowed' })
    }

    if (action === 'status') {
      if (request.method !== 'GET') return reply(405, { code: 'method-not-allowed' })
      const key = bearer(request)
      if (!key) return reply(403, { code: 'key-required' })
      const result = await service.status(id, key)
      return reply(result.status, result.body)
    }

    if (request.method !== 'POST') return reply(405, { code: 'method-not-allowed' })
    if (request.headers.get('origin') !== origin) return reply(403, { code: 'origin-rejected' })
    if (action === 'done') {
      const key = bearer(request)
      if (!key) return reply(403, { code: 'key-required' })
      if (!(await discard(request, CONTROL_BODY))) return reply(413, { code: 'request-too-large' })
      const result = await service.done(id, key)
      return reply(result.status, result.body)
    }
    const body = await readJson(request, CONTROL_BODY)
    if (!body.ok) return bodyError(body, 'request-too-large')

    if (action === 'qr' || action === 'revoke') {
      const key = bearer(request)
      if (!key) return reply(403, { code: 'key-required' })
      const result = action === 'qr'
        ? await service.issueQr(id, key, body.value)
        : await service.revoke(id, key, body.value)
      return reply(result.status, result.body)
    }
    const result = action === 'preview'
      ? await service.preview(id, body.value)
      : await service.claim(id, body.value)
    return reply(result.status, result.body)
  }
}
