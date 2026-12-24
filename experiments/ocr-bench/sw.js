// Isolated experiment asset cache only. Not BrewMate production Workbox/service worker.
const CACHE='bm-ocr446-assets-v1';
self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',ev=>ev.waitUntil(self.clients.claim()));
self.addEventListener('fetch',ev=>{
 const url=new URL(ev.request.url);
 if(url.origin!==location.origin){ev.respondWith(Response.error());return;}
 if(ev.request.method!=='GET'||!/^\/(local-ocr\/v7|ort|runtime|fixtures|assets)\//.test(url.pathname))return;
 ev.respondWith((async()=>{
  const cache=await caches.open(CACHE);
  const old=await cache.match(ev.request);
  if(old)return old;
  const response=await fetch(ev.request);
  if(response.ok)await cache.put(ev.request,response.clone());
  return response;
 })());
});
