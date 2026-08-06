// sw.js — offline support.
//
// Strategy: network-first with a short timeout, falling back to cache.
//
// The first version of this was cache-first, which opens instantly offline but
// means a phone keeps showing the previous version of the app until some later
// launch — you push a change, pick up your phone, and nothing has changed. The
// app is only ~70 KB, so preferring the network costs a few hundred
// milliseconds on a good connection and nothing at all on a bad one, since the
// timeout drops straight to cache.
//
// Bump CACHE whenever the shell changes.

const CACHE = 'mealtracker-v14';
const NET_TIMEOUT_MS = 2500;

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
      // cache.add() goes through the browser's own HTTP cache, and GitHub Pages
      // serves assets with a ten-minute max-age. That produced a genuinely
      // confusing failure: a phone picked up new JavaScript but kept the old
      // stylesheet, because one file happened to be revalidated and the other
      // was served from Chrome's cache. Fetching with {cache: 'reload'} forces
      // every shell file to come from the network, so the set is always
      // internally consistent.
      //
      // Individually, not addAll(): that is all-or-nothing, so a single
      // missing file would abort the whole install and leave the old worker
      // in charge indefinitely.
      .then((c) => Promise.allSettled(
        SHELL.map((u) =>
          fetch(new Request(u, { cache: 'reload' }))
            .then((res) => (res.ok ? c.put(u, res) : Promise.reject(new Error(String(res.status)))))
        )
      ))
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
  if (request.method !== 'GET') return;                 // never cache writes
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;      // leave the sheet alone

  e.respondWith(networkFirst(request));
});

async function networkFirst(request) {
  const cache = await caches.open(CACHE);

  try {
    // {cache: 'no-cache'} forces revalidation against the server instead of
    // letting Chrome answer from its own HTTP cache.
    //
    // This is the whole ballgame. GitHub Pages serves assets with a ten-minute
    // max-age and a plain fetch() honours it, so "network-first" was still
    // handing back stale files — and WHICH files were stale depended on what
    // Chrome happened to be holding. That produced a phone running the new
    // stylesheet and new food data against the OLD JavaScript: styled
    // correctly, none of the new behaviour, and no obvious way to tell.
    //
    // The cost is one conditional request per file. The server answers 304
    // when nothing changed, so bytes only move when something actually differs.
    const fresh = await withTimeout(
      fetch(request.url, { cache: 'no-cache', credentials: 'same-origin' }),
      NET_TIMEOUT_MS
    );
    if (fresh && fresh.ok) {
      cache.put(request, fresh.clone());
      return fresh;
    }
    // A non-ok response (404, 500) is still an answer — but prefer a good
    // cached copy over showing the user an error page.
    const cached = await cache.match(request);
    return cached || fresh;
  } catch {
    // Offline, or the network was too slow to wait for.
    const cached = await cache.match(request);
    if (cached) return cached;
    // A navigation with nothing cached for this exact URL still ought to open
    // the app rather than the browser's dinosaur.
    if (request.mode === 'navigate') {
      const shell = await cache.match('./index.html') || await cache.match('./');
      if (shell) return shell;
    }
    throw new Error('offline and nothing cached');
  }
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('network timeout')), ms);
    promise.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (err) => { clearTimeout(timer); reject(err); }
    );
  });
}
