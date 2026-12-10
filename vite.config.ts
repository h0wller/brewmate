import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig(({ mode }) => {
  // The dedicated preview branch must not publish the experimental bundle to production.
  if (mode === 'experiment' && process.env.VERCEL_ENV === 'production') {
    throw new Error('Experimental build is not allowed in Vercel production')
  }
  return {
  plugins: [
    react(),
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
        background_color: '#17171a',
        theme_color: '#17171a',
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,ico,woff2}'],
        navigateFallbackDenylist: [/^\/api\//],
      },
    }),
  ],
  }
})