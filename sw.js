const CACHE = 'mishkat-v5';
const FILES = ['./', 'index.html', 'app.js?v=5', 'style.css?v=5', 'manifest.webmanifest', 'icon-192.png'];
self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
// network first, so updates arrive; the cache is used when offline
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then((r) => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data.json(); } catch (x) { /* show a generic reminder */ }
  e.waitUntil(self.registration.showNotification(d.title || 'تذكير من مشكاة', { tag: d.tag, renotify: !!d.tag, icon: 'icon-192.png', dir: 'rtl', lang: 'ar' }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then((list) => (list[0] ? list[0].focus() : self.clients.openWindow('./'))));
});
