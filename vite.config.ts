import { readFileSync, copyFileSync, mkdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

const paddleExperiment = process.env.VITE_BM_PADDLE_EXPERIMENT === '1'

export default defineConfig({
  plugins: [
    react(),
    ...(paddleExperiment ? [{
      name:'paddle-local-experiment',
      apply:'build' as const,
      writeBundle() {
        const input = process.env.BM_PADDLE_ASSETS
        if (!input) throw new Error('BM_PADDLE_ASSETS required for experimental OCR')
        const root = resolve(input)
        const manifest = JSON.parse(readFileSync(join(root,'manifest.json'),'utf8')) as Record<string,{bytes:number;sha256:string}>
        // Fixed local-only asset bundle. Never fetch dependencies here.
        if (!manifest['runtime.js'] || !manifest['models/PP-OCRv5_mobile_det_onnx.tar'] || !manifest['models/cyrillic_PP-OCRv5_mobile_rec_onnx.tar']) throw new Error('Incomplete OCR manifest')
        for (const [file,expected] of Object.entries(manifest)) {
          if (!/^(?:runtime\.js|(?:assets|models|wasm)\/[a-zA-Z0-9._-]+)$/u.test(file)) throw new Error('Invalid OCR asset path')
          const source=join(root,file), bytes=readFileSync(source)
          if (bytes.length!==expected.bytes || createHash('sha256').update(bytes).digest('hex')!==expected.sha256) throw new Error('OCR asset checksum mismatch: '+file)
          const target=join('dist/local-ocr/paddle-rd-v1',file)
          mkdirSync(dirname(target),{recursive:true});copyFileSync(source,target)
        }
      },
    }] : []),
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
          urlPattern: ({ sameOrigin, url }) => sameOrigin && url.pathname.startsWith('/local-ocr/v7/'),
          handler: 'CacheFirst',
          options: { cacheName: 'brewmate-local-ocr-v7', cacheableResponse: { statuses: [200] } },
        }, ...(paddleExperiment ? [{
          urlPattern: ({ sameOrigin, url }: {sameOrigin:boolean;url:URL}) => sameOrigin && url.pathname.startsWith('/local-ocr/paddle-rd-v1/'),
          handler: 'CacheFirst' as const,
          options: { cacheName: 'brewmate-paddle-rd-v1', cacheableResponse: { statuses: [200] } },
        }] : [])],
      },
    }),
  ],
})