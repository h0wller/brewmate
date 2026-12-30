import { existsSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

type PaddleAsset = {bytes:number;sha256:string}
function paddleManifest(root:string): Record<string,PaddleAsset> {
  const manifest=JSON.parse(readFileSync(join(root,'manifest.json'),'utf8')) as Record<string,PaddleAsset>
  const pinned=JSON.parse(readFileSync('src/ai/paddleRuntimeManifest.json','utf8')) as Record<string,PaddleAsset>
  const keys=Object.keys(pinned)
  if(!manifest||Object.keys(manifest).length!==keys.length||keys.some(file=>!Object.hasOwn(manifest,file)||manifest[file]?.bytes!==pinned[file].bytes||manifest[file]?.sha256!==pinned[file].sha256))throw new Error('Unknown OCR asset manifest')
  return pinned
}
function verifiedPaddleFile(root:string,file:string,expected:PaddleAsset) {
  if(!/^(?:runtime\.js|NOTICE\.txt|(?:assets|models|wasm)\/[a-zA-Z0-9._-]+)$/u.test(file))throw new Error('Invalid OCR asset path')
  const bytes=readFileSync(join(root,file))
  if(bytes.length!==expected.bytes||createHash('sha256').update(bytes).digest('hex')!==expected.sha256)throw new Error('OCR asset checksum mismatch: '+file)
  return bytes
}

const paddleRoot=resolve(process.env.BM_PADDLE_ASSETS??'experiments/paddle-runtime-v2/dist-app')
export default defineConfig({
  plugins: [
    react(),
    {
      name:'paddle-local-runtime',
      configureServer(server) {
        // Controlled tests may supply their own runtime response. An ordinary
        // npm run dev prepares the same verified assets as the build.
        const prefix = '/local-ocr/paddle-rd-v4/'
        server.middlewares.use((request,response,next) => {
          const pathname = (request.url ?? '').split('?')[0]
          if (!pathname.startsWith(prefix)) return next()
          if(request.method!=='GET'&&request.method!=='HEAD'){response.statusCode=405;response.setHeader('Allow','GET, HEAD');response.end();return}
          const file = pathname.slice(prefix.length)
          try {
            const assets = paddleManifest(paddleRoot)
            if (!Object.hasOwn(assets,file)) { response.statusCode=404;response.end();return }
            const bytes = verifiedPaddleFile(paddleRoot,file,assets[file])
            response.setHeader('Content-Type',file.endsWith('.wasm')?'application/wasm':/\.m?js$/.test(file)?'text/javascript':file.endsWith('.txt')?'text/plain':'application/octet-stream')
            response.setHeader('Content-Length',bytes.length)
            response.end(request.method === 'HEAD' ? undefined : bytes)
          } catch {
            response.statusCode=503;response.end('Verified OCR assets unavailable')
          }
        })
      },
      generateBundle() {
        if(existsSync('public/local-ocr/v7'))throw new Error('Remove the obsolete generated public/local-ocr/v7 assets before building')
        const pinned=paddleManifest(paddleRoot)
        for (const [file,expected] of Object.entries(pinned)) {
          const bytes=verifiedPaddleFile(paddleRoot,file,expected)
          // Vite writes to its resolved output directory (including isolated PWA builds).
          this.emitFile({type:'asset',fileName:'local-ocr/paddle-rd-v4/'+file,source:bytes})
        }
      },
    } satisfies Plugin,
    {
      name: 'bean-glossary',
      generateBundle() {
        this.emitFile({ type: 'asset', fileName: 'bean-glossary.json', source: readFileSync('bean-glossary.json') })
      },
    },
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: null,
      manifest: {
        name: 'BrewMate — кофе, каппинг, AI',
        short_name: 'BrewMate',
        description: 'Рецепты и таймер, каппинг SCA/CoE, скан зерна, AI-рецепты',
        lang: 'ru',
        start_url: '/',
        display: 'standalone',
        background_color: '#141B17',
        theme_color: '#141B17',
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,webp,ico,woff2}'],
        globIgnores: ['local-ocr/**'],
        navigateFallbackDenylist: [/^\/api\//, /^\/local-ocr\//],
        runtimeCaching: [{
          urlPattern: ({ sameOrigin, url }: {sameOrigin:boolean;url:URL}) => sameOrigin && url.pathname.startsWith('/local-ocr/paddle-rd-v4/'),
          handler: 'CacheFirst' as const,
          options: { cacheName: 'brewmate-paddle-rd-v4', cacheableResponse: { statuses: [200] } },
        }],
      },
    }),
  ],
})
