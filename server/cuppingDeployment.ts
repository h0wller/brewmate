import { createHash } from 'node:crypto'
import { createCuppingLobbyService } from './cuppingLobby.js'
import { cuppingLobbyHttp } from './cuppingLobbyHttp.js'
import { lobbyRpcStore } from './cuppingLobbyRpc.js'
import { cuppingProtocol } from './cuppingProtocol.js'

const opaque = /^[a-f0-9]{64}$/

function strictOrigin(value: unknown): string|undefined {
  if (typeof value !== 'string') return
  try { const url = new URL(value); if (url.protocol === 'https:' && url.origin === value) return url.origin }
  catch { return }
}

/** Deployment is disabled by default; room storage must be distinct from the main BrewMate DB. */
export function cuppingDeployment(env:NodeJS.ProcessEnv, fetcher:typeof fetch = fetch) {
  const OFF = () => Response.json({enabled:false}, { status:503,headers:{'cache-control':'no-store'} })
  const dynamicPreviewHost = env.VERCEL_ENV === 'preview' && /^[a-z0-9-]+\.vercel\.app$/.test(env.VERCEL_URL ?? '')
    ? 'https://' + env.VERCEL_URL : undefined
  const origin = strictOrigin(env.CUPPING_APP_ORIGIN ?? dynamicPreviewHost)
  const data = strictOrigin(env.CUPPING_ROOM_DB_URL)
  const key = env.CUPPING_ROOM_PUBLISHABLE_KEY
  const token = env.CUPPING_ROOM_RPC_TOKEN
  const primary = strictOrigin(env.VITE_SUPABASE_URL)
  const allowedStage = env.VERCEL_ENV === 'preview' || env.VERCEL_ENV === 'production'
  if (env.CUPPING_ENABLED !== '1' || !allowedStage || !origin || !data ||
      !/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(data) ||
      data === primary || data === 'https://atdesokgnkobwwbkmthi.supabase.co' ||
      !key?.startsWith('sb_publishable_') || !token || !opaque.test(token)) return OFF

  const store = lobbyRpcStore(async (action,args) => {
    const response = await fetcher(data + '/rest/v1/rpc/bm_cupping_v1_' + action,{
      method:'POST',headers:{apikey:key,'content-type':'application/json'},
      body:JSON.stringify({...args,p_token:token}),redirect:'error',signal:AbortSignal.timeout(2200),
    })
    if (!response.ok) throw new Error('Room store unavailable.')
    return response.json()
  })
  const route = cuppingLobbyHttp({
    service:createCuppingLobbyService({store,getProtocol:cuppingProtocol}),origin,
    // Returning the digest is NOT a successful redemption. Only the atomic create RPC consumes it.
    authorizeHost:async request => {
      const code = request.headers.get('x-cupping-organizer')
      return code && opaque.test(code) ? createHash('sha256').update(code).digest('hex') : false
    },
  })
  return async (request:Request) => {
    // Exact direct request or canonical rewrite target (no second route-like query accepted).
    const url = new URL(request.url)
    if (url.origin !== origin) return OFF()
    if (url.pathname === '/api/cupping-room' && url.searchParams.size === 1) {
      const path = url.searchParams.get('path')
      if (!path || !/^\/(?:status|rooms(?:\/[a-f0-9]{32}(?:\/(?:join|start|advance|submit|reveal))?)?)$/.test(path)) return OFF()
      return dispatch(new Request(origin + '/api/cupping' + path,request))
    }
    return dispatch(request)
  }
  async function dispatch(request: Request) {
    const url = new URL(request.url)
    if (request.method === 'GET' && url.pathname === '/api/cupping/status' && !url.search)
      return Response.json({enabled:true,organizerCode:true},{headers:{'cache-control':'no-store'}})
    return route(request)
  }
}
