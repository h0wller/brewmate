import { createHash } from 'node:crypto'
import { createCuppingLobbyService } from './cuppingLobby.js'
import { cuppingLobbyHttp, HostAccessDenied } from './cuppingLobbyHttp.js'
import { lobbyRpcStore } from './cuppingLobbyRpc.js'
import { cuppingProtocol } from './cuppingProtocol.js'

const opaque = /^[a-f0-9]{64}$/
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const providerSubject = /^[A-Za-z0-9._~-]{1,255}$/
const obj = (value:unknown): Record<string,unknown> | undefined => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string,unknown> : undefined
const normalizedEmail = (value:unknown) => typeof value === 'string' ? value.trim().toLowerCase() : ''

// Only the authoritative /auth/v1/user response reaches this helper. GoTrue
// v2.180 returns its provider_id as identity.id; newer documentation names
// provider_id. Require agreement with authenticated provider metadata, never
// editable user_metadata, and fail closed on ambiguous identities.
function verifiedGoogleSubject(user:Record<string,unknown>) {
  const email = normalizedEmail(user.email)
  if (!email || user.is_anonymous !== false || typeof user.email_confirmed_at !== 'string' ||
      !Number.isFinite(Date.parse(user.email_confirmed_at)) || !Array.isArray(user.identities)) return
  const subjects = user.identities.flatMap(value => {
    const identity = obj(value)
    const data = obj(identity?.identity_data)
    const subject = identity?.provider_id ?? identity?.id
    return identity?.provider === 'google' && identity.user_id === user.id &&
      typeof subject === 'string' && providerSubject.test(subject) && data?.sub === subject &&
      data.email_verified === true && normalizedEmail(data.email) === email ? [subject] : []
  })
  if (subjects.length === 1) return subjects[0]
}


// Telegram has no email or UserInfo. Trust only what GoTrue wrote from the
// verified ID token: identity id == sub, plus issuer. A second linked identity
// is ambiguous: providers are never merged.
function verifiedTelegramSubject(user:Record<string,unknown>) {
  if (user.is_anonymous !== false || !Array.isArray(user.identities) || user.identities.length !== 1) return
  const identity = obj(user.identities[0])
  const data = obj(identity?.identity_data)
  const subject = identity?.provider_id ?? identity?.id
  return identity?.provider === 'custom:telegram' && identity.user_id === user.id &&
    typeof subject === 'string' && providerSubject.test(subject) && data?.sub === subject &&
    data.iss === 'https://oauth.telegram.org' ? subject : undefined
}

function strictOrigin(value: unknown): string|undefined {
  if (typeof value !== 'string') return
  try { const url = new URL(value); if (url.protocol === 'https:' && url.origin === value) return url.origin }
  catch { return }
}

/** Deployment is disabled by default; room storage must be distinct from the main BrewMate DB. */
export function cuppingDeployment(env:NodeJS.ProcessEnv, fetcher:typeof fetch = fetch, now = Date.now) {
  const OFF = () => Response.json({enabled:false}, { status:503,headers:{'cache-control':'no-store'} })
  const dynamicPreviewHost = env.VERCEL_ENV === 'preview' && /^[a-z0-9-]+\.vercel\.app$/.test(env.VERCEL_URL ?? '')
    ? 'https://' + env.VERCEL_URL : undefined
  const origin = strictOrigin(env.CUPPING_APP_ORIGIN ?? dynamicPreviewHost)
  const data = strictOrigin(env.CUPPING_ROOM_DB_URL)
  const key = env.CUPPING_ROOM_PUBLISHABLE_KEY
  // The current room project is also used by production. A free preview must
  // never redirect any production request or fall back to its existing RPCs.
  const isolated = env.CUPPING_PREVIEW_HOST_ISOLATED === '1'
  if ((env.CUPPING_PREVIEW_HOST_ISOLATED !== undefined && !['0','1'].includes(env.CUPPING_PREVIEW_HOST_ISOLATED)) ||
      (isolated && (env.VERCEL_ENV !== 'preview' || env.CUPPING_HOST_TELEGRAM_ENABLED === '1')) ||
      (env.VERCEL_ENV === 'preview' && env.CUPPING_HOST_SELF_SERVICE_ENABLED === '1' && !isolated)) return OFF
  const rpcPrefix = isolated ? 'bm_cupping_preview_host_' : 'bm_cupping_v1_'
  const token = isolated ? env.CUPPING_PREVIEW_HOST_RPC_TOKEN : env.CUPPING_ROOM_RPC_TOKEN
  if (isolated && token === env.CUPPING_ROOM_RPC_TOKEN) return OFF
  const primary = strictOrigin(env.VITE_SUPABASE_URL)
  const allowedStage = env.VERCEL_ENV === 'preview' || env.VERCEL_ENV === 'production'
  if (env.CUPPING_ENABLED !== '1' || !allowedStage || !origin || !data ||
      !/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(data) ||
      data === primary || data === 'https://atdesokgnkobwwbkmthi.supabase.co' ||
      !key?.startsWith('sb_publishable_') || !token || !opaque.test(token)) return OFF

  const selfServiceGoogle = env.CUPPING_HOST_SELF_SERVICE_ENABLED === '1'
  // Needs host-telegram.sql and the custom:telegram provider; see host-self-service.md.
  const selfServiceTelegram = selfServiceGoogle && env.CUPPING_HOST_TELEGRAM_ENABLED === '1'
  const hostAuth = env.CUPPING_HOST_AUTH_ENABLED === '1' ? {url:data, publishableKey:key, ...(selfServiceGoogle ? {selfServiceGoogle:true} : {}), ...(selfServiceTelegram ? {selfServiceTelegram:true} : {})} : undefined
  const store = lobbyRpcStore(async (action,args) => {
    const response = await fetcher(data + '/rest/v1/rpc/' + rpcPrefix + action,{
      method:'POST',headers:{apikey:key,'content-type':'application/json'},
      body:JSON.stringify({...args,p_token:token}),redirect:'error',signal:AbortSignal.timeout(2200),
    })
    if (action === 'create' && response.status === 403 && (await response.json()).code === 'PT403')
      throw new HostAccessDenied()
    if (!response.ok) throw new Error('Room store unavailable.')
    return response.json()
  })
  const descriptiveEnabled = env.CUPPING_SCA103_ENABLED === '1'
  const route = cuppingLobbyHttp({
    service:createCuppingLobbyService({store,getProtocol:method => method === 'sca-103-2024' && !descriptiveEnabled ? undefined : cuppingProtocol(method),now}),origin,
    // Returning the digest is NOT a successful redemption. Only the atomic create RPC consumes it.
    authorizeHost:async request => {
      const code = request.headers.get('x-cupping-organizer')
      const authorization = request.headers.get('authorization')
      if (authorization !== null) {
        if (!hostAuth || code !== null || !/^Bearer [^\s,]+$/.test(authorization)) return false
        // Ask this room project's Auth server. Never trust a client-supplied id or JWT payload.
        const response = await fetcher(data + '/auth/v1/user', {
          headers:{apikey:key, authorization}, redirect:'error', cache:'no-store', signal:AbortSignal.timeout(2500),
        })
        if (response.status >= 500 || response.status === 429) throw new Error('Auth unavailable')
        if (!response.ok) return false
        const user = obj(await response.json())
        if (!user || typeof user.id !== 'string' || !uuid.test(user.id)) return false
        const telegram = selfServiceTelegram ? verifiedTelegramSubject(user) : undefined
        if (telegram) return 'host-telegram:' + user.id.toLowerCase() + ':' + telegram
        if (!user.email || !user.email_confirmed_at || user.is_anonymous) return false
        const subject = selfServiceGoogle ? verifiedGoogleSubject(user) : undefined
        return subject ? 'host-google:' + user.id.toLowerCase() + ':' + subject : 'host:' + user.id
      }
      return code && opaque.test(code) ? createHash('sha256').update(code).digest('hex') : false
    },
  })
  let readyUntil = 0
  let ready = false
  let pendingReadiness: Promise<boolean> | undefined
  return async (request:Request) => {
    // Exact direct request or canonical rewrite target (no second route-like query accepted).
    const url = new URL(request.url)
    if (url.origin !== origin) return OFF()
    if (url.searchParams.size === 1 && url.searchParams.has('path')) {
      const path = url.searchParams.get('path')
      if (!path || !/^\/(?:status|rooms(?:\/[a-f0-9]{32}(?:\/(?:join|join-host|start|advance|previous|pause|resume|submit|reveal|ready|cancel))?)?)$/.test(path)) return OFF()
      const canonical = '/api/cupping' + path
      // Vercel can pass the public path together with the rewrite destination query.
      if (url.pathname !== '/api/cupping-room' && url.pathname !== canonical) return OFF()
      return dispatch(new Request(origin + canonical,request))
    }
    return dispatch(request)
  }
  function statusReady() {
    if (readyUntil > Date.now()) return Promise.resolve(ready)
    pendingReadiness ??= (async () => {
      try {
        await store.read('0'.repeat(32))
        ready = true
      } catch { ready = false }
      readyUntil = Date.now() + (ready ? 45_000 : 8_000)
      return ready
    })().finally(() => { pendingReadiness = undefined })
    return pendingReadiness
  }
  async function dispatch(request: Request) {
    const url = new URL(request.url)
    if (request.method === 'GET' && url.pathname === '/api/cupping/status' && !url.search) {
      if (!await statusReady()) return OFF()
      return Response.json({enabled:true,organizerCode:true,hostAuth,...(descriptiveEnabled ? {groupMethods:['sca-103-2024','sca-104-2024']} : {})},{headers:{'cache-control':'no-store'}})
    }
    return route(request)
  }
}
