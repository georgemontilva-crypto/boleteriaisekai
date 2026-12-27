// Guarda la aplicación (código, fuentes, iconos) y el arte público de los boletos para que abra con mala señal.
// Nunca guarda datos de personas ni de ventas.
const SHELL = 'iw-shell', ASSETS = 'iw-assets-1';
self.addEventListener('install', (e) => e.waitUntil(caches.open(SHELL).then((c) => c.addAll(['/', '/icon-192.png'])).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || u.origin !== location.origin) return;
  if (r.mode === 'navigate') {
    e.respondWith(fetch(r).then((x) => { if (x.ok && !u.pathname.startsWith('/api/')) { const c = x.clone(); e.waitUntil(caches.open(SHELL).then((s) => s.put('/', c))); } return x; }).catch(async () => (await caches.match('/')) ?? Response.error()));
  } else if (/^\/(assets\/|icon-|api\/v1\/ticket-art\/)/.test(u.pathname)) {
    e.respondWith(caches.match(r).then((hit) => hit ?? fetch(r).then((x) => { if (x.ok) { const c = x.clone(); e.waitUntil(caches.open(ASSETS).then((s) => s.put(r, c))); } return x; })));
  }
});
