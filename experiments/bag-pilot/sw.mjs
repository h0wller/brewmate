// Isolated synthetic-only offline shell. It caches ONLY literal allowlisted
// loopback pilot assets, never the BrewMate product app or user data.
const CACHE = 'bm454-pilot-lab-shell-v2'
const ALLOW = [
  '/',
  '/experiments/bag-pilot/app.css',
  '/experiments/bag-pilot/app.mjs',
  '/experiments/bag-pilot/labModel',
  '/experiments/bag-pilot/labPure',
  '/experiments/bag-recovery/bagRecovery',
  '/src/beans/bagInventory',
]
const ALLOW_SET = new Set(ALLOW)

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE)
      .then(cache => cache.addAll(ALLOW))
      .then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim())
})

self.addEventListener('fetch', event => {
  const request = event.request
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  if (!ALLOW_SET.has(url.pathname)) return
  event.respondWith((async () => {
    const cache = await caches.open(CACHE)
    const cached = await cache.match(url.origin + url.pathname)
    if (cached) return cached
    try {
      const response = await fetch(request)
      if (response.ok) await cache.put(url.origin + url.pathname, response.clone())
      return response
    } catch {
      return new Response('offline: synthetic shell was not cached', {
        status: 503,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      })
    }
  })())
})
