const CACHE_NAME = 'mobimouse-pages-v67';
const ASSETS = [
  '/',
  '/styles.css',
  '/app.js',
  '/desk-fusion.js',
  '/sound.js',
  '/manifest.webmanifest',
  '/icon.svg'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

// Fast PWA start:
//  • Page loads try the network for at most 900 ms, then fall back to the cache.
//    A home-screen launch on a weak/offline network used to wait 4-5 s on a
//    network-first fetch before showing anything.
//  • Scripts, styles and icons are served from cache instantly and refreshed in
//    the background for the next launch (stale-while-revalidate), so the phone
//    never waits on JS before painting.
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/ws') || url.pathname.startsWith('/api/')) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(req, { ignoreSearch: true });

    if (req.mode === 'navigate') {
      if (cached) {
        const network = fetch(req)
          .then((res) => {
            if (res && res.ok) cache.put(req, res.clone());
            return res;
          })
          .catch(() => null);
        const timeout = new Promise((resolve) => setTimeout(() => resolve(null), 900));
        const first = await Promise.race([network, timeout]);
        return first || cached;
      }
      try {
        const res = await fetch(req);
        if (res && res.ok) cache.put(req, res.clone());
        return res;
      } catch {
        return (await cache.match('/')) || Response.error();
      }
    }

    if (cached) {
      const refresh = fetch(req)
        .then((res) => { if (res && res.ok) cache.put(req, res.clone()); })
        .catch(() => {});
      try { event.waitUntil(refresh); } catch {}
      return cached;
    }

    try {
      const res = await fetch(req);
      if (res && res.ok) cache.put(req, res.clone());
      return res;
    } catch {
      return Response.error();
    }
  })());
});
