// VK Веб-переглядач — офлайн-кеш сторінки (PWA). Пакети .vkv не кешуються: кожне посилання — свіжа модель.
const CACHE = 'vkw-0.4.0';
const FILES = ['./', 'index.html', 'app.js', 'viewer.js', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png', 'help.html'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  // спершу мережа (щоб оновлення доходили), без мережі — кеш
  e.respondWith(fetch(e.request).then(r => { const c = r.clone(); caches.open(CACHE).then(x => x.put(e.request, c)); return r; })
    .catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('index.html'))));
});
