// Garde l'appli utilisable hors connexion, en prenant la dernière version dès qu'il y a du réseau.
const CACHE = 'dashboard-v5';
const SHELL = ['./', './app.js', './manifest.webmanifest', './icon-192.png', './icon-512.png', './apple-touch-icon.png', './vendor/react.js', './vendor/react-dom.js', './vendor/geist.woff2'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    // Les autres applis (nutrition, muscu) partagent la même adresse : on ne touche qu'à nos propres fichiers.
    for (const k of await caches.keys()) if (k.startsWith('dashboard-') && k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  const fresh = fetch(req.url, { cache: 'no-cache' }).then((res) => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req.url, copy)); }
    return res;
  });
  const saved = () => caches.open(CACHE).then(async (c) => (await c.match(req.url, { ignoreSearch: true })) || (req.mode === 'navigate' ? c.match('./') : undefined));
  // Réseau lent : au bout de 2,5 s on ouvre la version gardée sur l'appareil.
  const slow = new Promise((ok) => setTimeout(ok, 2500)).then(saved).then((r) => r || fresh);
  e.respondWith(Promise.race([fresh, slow]).catch(async () => (await saved()) || Response.error()));
  e.waitUntil(fresh.catch(() => {}));
});

// Notification envoyée par serveur/index.ts
self.addEventListener('push', (e) => {
  let n = {}; try { n = e.data.json(); } catch (x) { /* message vide */ }
  e.waitUntil(self.registration.showNotification(n.title || 'Dashboard', { body: n.body || '', tag: n.tag || 'dash', icon: './icon-192.png', lang: 'fr', requireInteraction: !!n.stay }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then((l) => { const w = l.find((c) => c.url.startsWith(self.registration.scope)); return w ? w.focus() : self.clients.openWindow('./'); }));
});
