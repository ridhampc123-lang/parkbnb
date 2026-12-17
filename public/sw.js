// ParkBnB Mobile Progressive Web App Service Worker
// Version: 2.1.0
// Strict Real-Time & Security: NEVER serves stale cached HTML/RSC or authenticated/booking APIs.
// Caches immutable static bundles/icons cache-first for fast mobile performance on slow networks.

const CACHE_NAME = 'parkbnb-shell-v4';

const STATIC_SHELL_ASSETS = [
  '/manifest.json',
  '/icon.svg',
  '/icons/icon-192.svg',
  '/icons/icon-512.svg',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(STATIC_SHELL_ASSETS).catch(() => {});
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME) {
            return caches.delete(key);
          }
        })
      );
    })
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  if (event.request.method !== 'GET') {
    return;
  }

  // Never cache APIs, realtime SSE streams, maintenance screen, RSC payloads, or authenticated portals
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/account') ||
    url.pathname.startsWith('/host') ||
    url.pathname.startsWith('/admin') ||
    url.pathname.startsWith('/maintenance') ||
    url.pathname.startsWith('/search') ||
    url.pathname.startsWith('/parking') ||
    url.searchParams.has('_rsc') ||
    event.request.headers.get('rsc') === '1'
  ) {
    return;
  }

  // Cache-first for immutable hashed Next.js static chunks & PWA icons
  const isImmutableStatic =
    url.pathname.startsWith('/_next/static/') ||
    url.pathname.startsWith('/icons/') ||
    url.pathname === '/icon.svg' ||
    url.pathname === '/manifest.json';

  if (isImmutableStatic) {
    event.respondWith(
      caches.match(event.request).then((cachedResponse) => {
        if (cachedResponse) {
          return cachedResponse;
        }
        return fetch(event.request).then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            caches.open(CACHE_NAME).then((cache) => {
              cache.put(event.request, networkResponse.clone());
            });
          }
          return networkResponse;
        });
      })
    );
    return;
  }

  // Network-first for public HTML pages so mobile always sees fresh data
  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request).catch(() => caches.match('/'))
    );
  }
});
