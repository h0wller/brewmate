import type { createCuppingLobbyService } from './cuppingLobby.js'

export class HostAccessDenied extends Error {}

type LobbyService = ReturnType<typeof createCuppingLobbyService>

const reply = (status: number, body: unknown) => Response.json(body, {
  status, headers:{'cache-control':'no-store','referrer-policy':'no-referrer'},
})

async function readJson(request: Request) {
  if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json' || !request.body) return
  const reader = request.body.getReader()
  const decoder = new TextDecoder('utf-8', {fatal:true})
  let bytes = 0
  let text = ''
  while (true) {
    const data = await reader.read()
    if (data.done) break
    bytes += data.value.byteLength
    if (bytes > 16_384) { await reader.cancel(); return }
    text += decoder.decode(data.value, {stream:true})
  }
  return JSON.parse(text + decoder.decode()) as unknown
}

/** Not registered in production. The deployment supplies an explicit origin and host authorizer. */
export function cuppingLobbyHttp({
  service, origin, authorizeHost,
}: {
  service: LobbyService
  origin: string
  authorizeHost: (request: Request) => Promise<boolean|string>
}) {
  const validated = new URL(origin)
  if (validated.origin !== origin || (validated.protocol !== 'https:' &&
      !(validated.protocol === 'http:' && ['localhost','127.0.0.1'].includes(validated.hostname))))
    throw new Error('Expected the canonical app origin.')
  return async (request: Request) => {
    const url = new URL(request.url)
    if (url.origin !== origin || url.search) return reply(404, {code:'not-found'})
    const creating = url.pathname === '/api/cupping/rooms'
    const match = url.pathname.match(/^\/api\/cupping\/rooms\/([a-f0-9]{32})(?:\/(join|join-host|start|advance|previous|pause|resume|submit|reveal|ready|cancel))?$/)
    if (!creating && !match) return reply(404, {code:'not-found'})
    const command = creating || match?.[2] !== undefined
    if (request.method !== (command ? 'POST' : 'GET')) return reply(405, {code:'method-not-allowed'})
    if (command && request.headers.get('origin') !== origin) return reply(403, {code:'origin-rejected'})
    try {
      if (creating) {
        const authority = await authorizeHost(request)
        if (!authority) return request.headers.has('authorization')
          ? reply(401, {code:'host-session-required'}) : reply(403, {code:'host-required'})
        let setup: unknown
        try { setup = await readJson(request) }
        catch { return reply(400, {code:'invalid-json'}) }
        if (setup && typeof setup === 'object' && 'stageNavigation' in setup && setup.stageNavigation === true &&
            request.headers.get('x-bm-stage-navigation') !== '1') return reply(409,{code:'stage-navigation-client-required'})
        const result = await service.create(setup, authority)
        return reply(result.status, result.body)
      }
      if (!match) return reply(404, {code:'not-found'})
      const key = request.headers.get('authorization')?.match(/^Bearer ([a-f0-9]{32})$/)?.[1]
      const [, id, commandName] = match
      const action = commandName === 'join' || commandName === 'join-host' || commandName === 'start' || commandName === 'advance' || commandName === 'previous' || commandName === 'pause' || commandName === 'resume' || commandName === 'submit' || commandName === 'reveal' || commandName === 'ready' || commandName === 'cancel'
        ? commandName : 'read'
      let data: unknown
      if (action === 'submit' || action === 'advance' || action === 'previous' || action === 'ready' || ((action === 'reveal' || action === 'pause' || action === 'resume' || action === 'start' || action === 'join' || action === 'join-host') && request.body)) {
        try { data = await readJson(request) }
        catch { return reply(400, {code:'invalid-json'}) }
      }
      const result = await service.room(id, key, action, data, request.headers.get('x-bm-room-client') === 'cva-103-v1', request.headers.get('x-bm-stage-ready') === '1', request.headers.get('x-bm-stage-navigation') === '1')
      return reply(result.status, result.body)
    } catch (error) {
      if (error instanceof HostAccessDenied) return reply(403, {code:'host-not-allowed'})
      return reply(503, {code:'room-unavailable'})
    }
  }
}
