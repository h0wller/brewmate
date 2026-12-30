import { defineConfig, mergeConfig, type Plugin } from 'vite'
import app from '../../vite.config'
import { createCuppingLobbyService, type LobbyRecord } from '../../server/cuppingLobby'
import { cuppingProtocol } from '../../server/cuppingProtocol'
import { cuppingLobbyHttp } from '../../server/cuppingLobbyHttp'

const port = Number(process.env.BM_ROOM_QA_PORT ?? 4189)
const origin = 'http://127.0.0.1:' + port

const protocol = cuppingProtocol('sca-104-2024')!
const stageProtocol = { ...protocol, manualSteps:protocol.manualSteps?.map(step =>
  step.waitSeconds ? {...step,waitSeconds:2} : step) }

function loopbackRoomFixture(): Plugin {
  return {
    name:'loopback-room-fixture',
    apply:'serve',
    configureServer(server) {
      const storage = new Map<string,{version:number;state:LobbyRecord}>()
      const service = createCuppingLobbyService({
        store:{
          read:async id => structuredClone(storage.get(id) ?? null),
          create:async (id,state) => {
            if (storage.size >= 24 || storage.has(id)) return false
            storage.set(id,{version:0,state:structuredClone(state)})
            return true
          },
          replace:async (id,version,state) => {
            if (storage.get(id)?.version !== version) return false
            storage.set(id,{version:version+1,state:structuredClone(state)})
            return true
          },
        },
        getProtocol:method => method !== 'sca-2004' ? stageProtocol : undefined,
      })
      const route = cuppingLobbyHttp({service,origin, authorizeHost:async () => true})
      server.middlewares.use(async (req,res,next) => {
        const requested = new URL(req.url ?? '/',origin)
        // One isolated in-memory store per browser test. The 24-room guard
        // remains in force within each test; only the loopback fixture can reset.
        if (requested.pathname === '/__bm-qa-room-reset') {
          if (requested.search || req.method !== 'POST' || req.headers.host !== new URL(origin).host ||
              req.socket.remoteAddress !== '127.0.0.1' || req.headers['x-bm-qa-room-reset'] !== '1') {
            res.writeHead(403).end();return
          }
          storage.clear();res.writeHead(204,{'cache-control':'no-store'}).end();return
        }
        // Synthetic local OAuth provider: a genuine HTTP 302 for WebKit.
        // Never allow an arbitrary return URL or a remote request.
        if (requested.pathname === '/auth/v1/authorize') {
          const outcome = requested.searchParams.get('qa_outcome')
          const expected = origin+'/?bm_room_host=1'
          if (req.method !== 'GET' || req.headers.host !== new URL(origin).host ||
              req.socket.remoteAddress !== '127.0.0.1' ||
              !['google','custom:telegram'].includes(requested.searchParams.get('provider')??'') ||
              requested.searchParams.get('redirect_to') !== expected ||
              requested.searchParams.get('code_challenge_method') !== 's256' ||
              !requested.searchParams.get('code_challenge') ||
              (outcome !== 'cancel' && outcome !== 'success')) {
            res.writeHead(400);res.end();return
          }
          res.writeHead(302,{location:expected+(outcome==='cancel'?'&error=access_denied':'&code=synthetic-code'),'cache-control':'no-store'})
          res.end();return
        }
        if (requested.pathname !== '/api/cupping-room') { next(); return }
        if (req.headers.host !== new URL(origin).host || req.socket.remoteAddress !== '127.0.0.1') {
          res.writeHead(403);res.end();return
        }
        if (requested.searchParams.get('path') === '/status' && req.method === 'GET') {
          res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'})
          res.end(JSON.stringify({enabled:true,organizerCode:false,groupMethods:['sca-103-2024','sca-104-2024']}));return
        }
        try {
          const method = req.method ?? 'GET'
          const headers = new Headers()
          for (const [name,value] of Object.entries(req.headers)) if (typeof value === 'string') headers.set(name,value)
          const chunks: Buffer[] = []
          let total=0
          if (method === 'POST') for await (const chunk of req.iterator({destroyOnReturn:false})) {
            total += chunk.length
            if (total > 16_384) { req.resume();res.writeHead(413);res.end();return }
            chunks.push(chunk)
          }
          const path = requested.searchParams.get('path') ?? ''
          if (!/^\/rooms(?:\/[a-f0-9]{32}(?:\/(?:join|join-host|start|advance|previous|pause|resume|submit|reveal|ready|cancel))?)?$/.test(path)) {
            res.writeHead(404);res.end();return
          }
          const response = await route(new Request(origin+'/api/cupping'+path,{method,headers,body:total ? Buffer.concat(chunks).toString('utf8') : undefined}))
          res.writeHead(response.status,Object.fromEntries(response.headers))
          res.end(await response.text())
        } catch { res.writeHead(503);res.end() }
      })
    },
  }
}

export default defineConfig(mergeConfig(app,{
  define:{'import.meta.env.VITE_BM_CUPPING_LOCAL':JSON.stringify('1')},
  plugins:[loopbackRoomFixture()],
  server:{host:'127.0.0.1',port,strictPort:true},
}))
