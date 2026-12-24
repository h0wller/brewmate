import { createPairingService } from './pairing.js'
import { pairingHttp } from './pairingHttp.js'
import { createPairingRpcStore, pairingRpcClientFromEnv } from './pairingRpcStore.js'
import type { PairingRpcClient } from './pairingRpcStore.js'

/* Production-совместимый вход relay. Выключен по умолчанию: без явных переменных
   окружения endpoint отвечает 503 и ничего не читает и не пишет.

   В серверном окружении живут публичный anon/publishable ключ и серверный
   RPC-токен (digest в bm_pairing_v1.access); service_role не используется.
   Клиент доказывает доступ к сессии host/guest/QR-ключами, а SQL закрывает
   схему и таблицу для anon/authenticated/service_role и разрешает четыре RPC
   только роли anon с проверкой серверного токена. */

const supabaseUrl = /^https:\/\/[a-z0-9]{20}\.supabase\.co$/
// Явный denylist: даже без VITE_SUPABASE_URL в runtime основная production-база отклоняется.
const PRODUCTION_DB = 'https://atdesokgnkobwwbkmthi.supabase.co'

function strictOrigin(value: unknown): string | undefined {
  if (typeof value !== 'string') return
  try { const url = new URL(value); if (url.protocol === 'https:' && url.origin === value) return url.origin }
  catch { return }
}

function limit(value: unknown, fallback: number, max: number): number {
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) && parsed > 0 ? Math.min(parsed, max) : fallback
}

export function pairingDeployment(env: NodeJS.ProcessEnv, options: {
  client?: PairingRpcClient
  now?: () => number
} = {}) {
  const OFF = () => Response.json({ enabled: false }, { status: 503, headers: { 'cache-control': 'no-store' } })
  const origin = strictOrigin(env.PAIRING_APP_ORIGIN)
  const data = strictOrigin(env.PAIRING_DB_URL)
  const primary = strictOrigin(env.VITE_SUPABASE_URL)
  const publishableKey = env.PAIRING_PUBLISHABLE_KEY
  const rpcToken = env.PAIRING_RPC_TOKEN
  const allowedStage = env.VERCEL_ENV === 'preview' || env.VERCEL_ENV === 'production'
  if (env.PAIRING_ENABLED !== '1' || !allowedStage || !origin || !data || !supabaseUrl.test(data) ||
      data === primary || data === PRODUCTION_DB ||
      !publishableKey?.startsWith('sb_publishable_') || !rpcToken) return OFF

  const now = options.now ?? Date.now
  const client = options.client ?? pairingRpcClientFromEnv({
    PAIRING_SUPABASE_URL: data,
    PAIRING_SUPABASE_KEY: publishableKey,
  })
  // Минимально привилегированный доступ: anon-ключ + серверный RPC-токен, без service_role.
  const store = createPairingRpcStore({ client, prefix: 'bm_pairing_v1_', token: rpcToken })
  /* Vercel Functions принимают тело до 4.5 МБ (Hobby), и ответ тоже ограничен
     4.5 МБ. Снимок читается целиком, поэтому держим 4 МиБ с запасом на JSON. */
  const bodyLimit = limit(env.PAIRING_MAX_BODY, 4 * 1024 * 1024, 4 * 1024 * 1024)
  const service = createPairingService({ store, now, maxSnapshotBytes: bodyLimit })
  const http = pairingHttp({
    service, origin, now,
    rateLimit: limit(env.PAIRING_RATE_LIMIT, 120, 600),
    maxBody: bodyLimit,
    // Vercel перезаписывает X-Real-IP/X-Forwarded-For адресом клиента.
    trustProxyHeaders: true,
  })

  /* TTL-очистка ленивая: не чаще раза в 10 минут на инстанс, ошибка базы не
     ломает сам запрос и даст повторить очистку позже. */
  const SWEEP_INTERVAL = 10 * 60_000
  let sweptAt = 0
  const lazySweep = () => {
    const time = now()
    if (time - sweptAt < SWEEP_INTERVAL) return
    sweptAt = time
    void store.sweep().catch(() => { sweptAt = 0 })
  }

  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url)
    if (url.origin !== origin) return OFF()
    let canonical = request
    if (url.searchParams.size === 1 && url.searchParams.has('path')) {
      // Vercel rewrite: /api/pairing/<...> приходит как /api/pairing?path=/<...>,
      // а при сохранении публичного пути — /api/pairing/<...>?path=/<...>.
      const path = url.searchParams.get('path') ?? ''
      if (!/^\/(?:sessions(?:\/[a-f0-9]{32}(?:\/(?:qr|preview|claim|revoke|status|done))?)?)?$/.test(path)) return OFF()
      const canonicalPath = '/api/pairing' + path
      if (url.pathname !== '/api/pairing' && url.pathname !== canonicalPath) return OFF()
      canonical = new Request(origin + canonicalPath, request)
    } else if (url.pathname !== '/api/pairing' && !url.pathname.startsWith('/api/pairing/')) {
      return OFF()
    }
    lazySweep()
    return http(canonical)
  }
}
