/* CineQ — PWA Service Worker v3 (offline static chunks, catalog SWR, Web Share Target & bounded pruning) */
const CACHE_NAME = "ht-pwa-shell-v3";
const STATIC_CACHE_NAME = "ht-pwa-static-v3";
const DATA_CACHE_NAME = "ht-pwa-data-v3";
const KEEP_CACHES = new Set([CACHE_NAME, STATIC_CACHE_NAME, DATA_CACHE_NAME]);
const MAX_STATIC_ENTRIES = 80;

async function pruneCache(cacheName, maxEntries) {
  try {
    const cache = await caches.open(cacheName);
    const keys = await cache.keys();
    if (keys.length <= maxEntries) return;
    const excess = keys.slice(0, keys.length - maxEntries);
    await Promise.all(excess.map((req) => cache.delete(req)));
  } catch {
    // ignore cache pruning failures on constrained TV browsers
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      cache
        .addAll(["./manifest.webmanifest", "./logo.svg", "./pwa-192x192.png", "./pwa-512x512.png"])
        .catch(() => undefined)
    )
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => !KEEP_CACHES.has(k)).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.includes("/api/")) return;

  // Cache-first for immutable hashed Next.js static JS/CSS/font bundles (instant offline app shell)
  if (url.pathname.includes("/_next/static/")) {
    event.respondWith(
      caches.open(STATIC_CACHE_NAME).then((cache) =>
        cache.match(req).then((cached) => {
          if (cached) return cached;
          return fetch(req).then((res) => {
            if (res.ok) {
              cache
                .put(req, res.clone())
                .then(() => pruneCache(STATIC_CACHE_NAME, MAX_STATIC_ENTRIES))
                .catch(() => undefined);
            }
            return res;
          });
        })
      )
    );
    return;
  }

  // Stale-while-revalidate for static split catalog JSON files (instant load on slow TV/mobile networks)
  if (url.pathname.includes("/data/") && url.pathname.endsWith(".json")) {
    event.respondWith(
      caches.open(DATA_CACHE_NAME).then((cache) =>
        cache.match(req).then((cached) => {
          const networkPromise = fetch(req)
            .then((res) => {
              if (res.ok) {
                cache.put(req, res.clone()).catch(() => undefined);
              }
              return res;
            })
            .catch(() => cached);
          return cached || networkPromise;
        })
      )
    );
    return;
  }

  // Network-first with static cache fallback for offline resilience
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok && (url.pathname.endsWith(".png") || url.pathname.endsWith(".svg") || url.pathname.endsWith(".webmanifest"))) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)).catch(() => undefined);
        }
        return res;
      })
      .catch(() => caches.match(req))
  );
});
