// TAO 3D Viewer service worker: keeps copies of the app, map data and timetables on the device so the
// map opens and works in timetable mode without internet (see web/offline.ts, "Save for offline").
//
// - App files and pages: from the network when possible (so updates arrive at once), saved copy offline.
// - Map data (/data, base map from data.gouv.fr): saved copy at once, refreshed in the background.
// - Timetables and the métropole outline: network first, saved copy offline.
// - Live data (/api/vehicles, /api/stops, /api/health): never saved, always live.

const VERSION = 'v3';
const APP = `tao-app-${VERSION}`;
const DATA = 'tao-data';
const BASEMAP = 'tao-basemap';
const NETWORK_TIMEOUT_MS = 4000; // slow network: use the saved copy instead of waiting

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(caches.open(APP).then((c) => c.add('/').catch(() => undefined)));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key.startsWith('tao-app-') && key !== APP) await caches.delete(key);
      await self.clients.claim(); // control the open page right away (needed for "Save for offline")
    })(),
  );
});

// 206 (part of a file, e.g. audio) cannot be stored in the cache.
const saveable = (res) => res && (res.ok || res.status === 204) && res.status !== 206 && res.type !== 'opaque';

async function networkFirst(request, cacheName, key = request, timeoutMs = NETWORK_TIMEOUT_MS) {
  const cache = await caches.open(cacheName);
  try {
    const res = await Promise.race([
      fetch(request),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), timeoutMs)),
    ]);
    if (saveable(res)) await cache.put(key, res.clone()).catch(() => undefined);
    return res;
  } catch (err) {
    const saved = await cache.match(key);
    if (saved) return saved;
    throw err;
  }
}

async function staleWhileRevalidate(event, request, cacheName) {
  const cache = await caches.open(cacheName);
  const saved = await cache.match(request);
  const refresh = fetch(request)
    .then(async (res) => {
      if (saveable(res)) await cache.put(request, res.clone());
      return res;
    })
    .catch(() => undefined);
  if (saved) {
    event.waitUntil(refresh);
    return saved;
  }
  const res = await refresh;
  return res ?? Response.error();
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  // Audio asks for parts of the file (Range): straight from the network, which answers that itself;
  // offline, the whole saved file (the alert sound is saved by "Save for offline").
  if (request.headers.has('range')) {
    return event.respondWith(fetch(request).catch(async (err) => (await caches.match(request.url)) ?? Promise.reject(err)));
  }
  const url = new URL(request.url);

  if (url.origin === self.location.origin) {
    const p = url.pathname;
    if (p.startsWith('/api/vehicles') || p.startsWith('/api/stops') || p.startsWith('/api/trips') || p === '/api/health') return; // live only
    if (p.startsWith('/data/')) return event.respondWith(staleWhileRevalidate(event, request, DATA));
    // Timetables can take a few seconds to build on the server the first time: wait longer for them.
    if (p.startsWith('/api/')) return event.respondWith(networkFirst(request, DATA, request, 30000));
    // Pages: one saved copy of the app page, whatever the address.
    // App page (/, /fr, /en): one saved copy whatever the address. Other pages (privacy) under their own address.
    if (request.mode === 'navigate') {
      const appPage = p === '/' || /^\/(fr|en)\/?$/.test(p);
      return event.respondWith(networkFirst(request, APP, appPage ? '/' : request));
    }
    return event.respondWith(networkFirst(request, APP));
  }

  // Base map from Etalab's OpenMapTiles service (style, tiles, fonts, icons).
  if (url.hostname.endsWith('data.gouv.fr')) return event.respondWith(staleWhileRevalidate(event, request, BASEMAP));
});
