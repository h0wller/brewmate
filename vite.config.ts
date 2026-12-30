import { readFileSync } from 'node:fs'
import { paddleAssets } from './scripts/paddle-runtime/assets.ts'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

const paddleExperiment = process.env.VITE_BM_PADDLE_EXPERIMENT === '1'

export default defineConfig({
  // One explicit process flag for both the application and asset pipeline.
  define: { 'import.meta.env.VITE_BM_PADDLE_EXPERIMENT': JSON.stringify(paddleExperiment ? '1' : '0') },
  plugins: [
    react(),
    ...(paddleExperiment ? [paddleAssets()] : []),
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