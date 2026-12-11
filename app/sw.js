// Offline-Cache: App-Dateien zuerst aus dem Cache, Fahrplandaten bevorzugt frisch aus dem Netz
const CACHE = 'kontrolltour-v4';
const APP = ['./', 'index.html', 'style.css', 'app.js', 'worker.js', 'planner.js', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'vendor/qrcode.js'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(APP)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(fetch(e.request).then(r => {
    const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
