// sw.js — offline shell.
//
// Strategy: cache-first for the app's own files so it opens instantly with no
// signal, and never touch the Apps Script endpoint (that's live data and must
// not be served stale). Bump CACHE when files change so phones pick up updates.

// Bump this whenever the app's files change, or phones keep serving the old
// ones from cache. Changing it makes the next launch fetch everything fresh and
// drop the previous cache on activate.
const CACHE = 'mealtracker-v2';

const SHELL = [
  './',
  './index.html',
  './css/app.css',
  './js/app.js',
  './js/model.js',
  './js/store.js',
  './js/sync.js',
  './js/scan.js',
  './js/chart.js',
  './seed/foods.json',
  './seed/defaults.json',
  './manifest.webmanifest',
  './icons/icon.svg',
  // Without this the pixel font silently falls back to a system monospace as
  // soon as the phone is offline.
  './fonts/press-start-2p-latin.woff2',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE)
      // addAll is all-or-nothing; one missing icon would abort the install, so
      // add individually and tolerate failures.
      .then((c) => Promise.allSettled(SHELL.map((u) => c.add(u))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const { request } = e;
  if (request.method !== 'GET') return;                 // never cache pushes
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;      // leave the sheet alone

  e.respondWith(
    caches.match(request).then((hit) => {
      const live = fetch(request)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(request, copy));
          }
          return res;
        })
        .catch(() => hit);
      // Serve from cache immediately when we have it; refresh in the background.
      return hit || live;
    })
  );
});
