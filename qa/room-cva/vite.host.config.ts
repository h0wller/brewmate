import { defineConfig, mergeConfig, type Plugin } from 'vite'
import app from '../../vite.config'
import { cuppingDeployment } from '../../server/cuppingDeployment'

const local = 'http://127.0.0.1:4197'
const origin = 'https://pilot.example'
const db = 'https://' + 'a'.repeat(20) + '.supabase.co'
const auth = 'http://127.0.0.1:54991'
const rest = 'http://127.0.0.1:54992'

// Exercise the deployment handler with only the network destinations replaced.
const endpoint = cuppingDeployment({
  CUPPING_ENABLED:'1', VERCEL_ENV:'production', CUPPING_APP_ORIGIN:origin,
  CUPPING_ROOM_DB_URL:db, CUPPING_ROOM_PUBLISHABLE_KEY:'sb_publishable_TEST_ONLY',
  CUPPING_ROOM_RPC_TOKEN:'ab'.repeat(32), CUPPING_SCA103_ENABLED:'1', CUPPING_HOST_AUTH_ENABLED:process.env.BM_HOST_TEST_CODE_ONLY === '1' ? '0' : '1',
}, async (target,init) => {
  const url = new URL(String(target))
  if (url.origin !== db) throw new Error('External requests disabled')
  if (url.pathname === '/auth/v1/user') return fetch(auth + '/user',init)
  if (!url.pathname.startsWith('/rest/v1/rpc/')) throw new Error('Unexpected request')
  return fetch(rest + url.pathname.slice('/rest/v1'.length),init)
})

const fixture: Plugin = {
  name:'room-host-local', apply:'serve',
  configureServer(server) {
    server.middlewares.use(async (req,res,next) => {
      if (!req.url?.startsWith('/api/cupping-room?')) return next()
      if (req.headers.host !== new URL(local).host || req.socket.remoteAddress !== '127.0.0.1' ||
          (req.method === 'POST' && req.headers.origin !== local)) {
        res.writeHead(403).end()
        return
      }
      try {
        const headers = new Headers({origin})
        for (const name of ['authorization','x-cupping-organizer','x-bm-room-client','x-bm-stage-ready','x-bm-stage-navigation','content-type']) {
          const value = req.headers[name]
          if (typeof value === 'string') headers.set(name,value)
        }
        let body = ''
        for await (const chunk of req) body += chunk
        const result = await endpoint(new Request(origin + req.url,{method:req.method,headers,body:body || undefined}))
        const json = await result.json()
        if (json?.hostAuth) json.hostAuth.url = local
        res.writeHead(result.status,Object.fromEntries(result.headers)).end(JSON.stringify(json))
      } catch { res.writeHead(503).end() }
    })
  },
}

export default defineConfig(mergeConfig(app,{
  define:{'import.meta.env.VITE_BM_CUPPING_LOCAL':JSON.stringify('1')},
  plugins:[fixture],
  server:{host:'127.0.0.1',port:4197,strictPort:true,
    proxy:{'/auth/v1':{target:auth,rewrite:(path:string) => path.slice('/auth/v1'.length)}},
  },
}))
