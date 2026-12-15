// public/sw.js — OUTRUN // 86 service worker (TDD §7 W14, PWA install).
// Strategy: precache the shell at install; navigations are network-first
// with a cached-shell fallback (offline play); same-origin GETs are
// cache-first with a runtime fill (Vite asset hashes make this safe).
// Registered from main.ts in production builds only — the dev server's HMR
// modules must never be cached.
const CACHE = 'outrun86-v3';
// All paths relative to the SW's own location: the game runs at the origin
// root (Cloudflare) AND under a GitHub Pages subpath (/WebVibes/Outrun-86/),
// where absolute '/…' keys would hit the hub instead of the shell.
const BASE = new URL('./', self.location);
const INDEX = new URL('index.html', BASE);
const SHELL = [
  BASE, INDEX,
  new URL('manifest.webmanifest', BASE),
  new URL('icons/icon-192.png', BASE),
  new URL('icons/icon-512.png', BASE),
];

self.addEventListener('install', (e) => {
  // Per-entry add with a catch: one missing shell file must not kill the
  // whole precache (qlex audit #5).
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => Promise.all(SHELL.map((p) => c.add(p).catch(() => undefined))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  // Origin equality, not string prefix: `https://app.com` must not match
  // `https://app.com.evil.tld/…` (qlex audit #5).
  if (new URL(req.url).origin !== self.location.origin) return;
  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(INDEX, copy));
          return res;
        })
        .catch(() => caches.match(INDEX)
          .then((r) => r || new Response('offline — shell not cached', { status: 504 }))),
    );
    return;
  }
  // S10 (R2-3): committed maps must reach PWA users WITHOUT a cache-version
  // bump — maps/ traffic (the index + every map file) goes NETWORK-FIRST with
  // runtime fill instead of the cache-first branch below. BASE-relative
  // matching keeps the GitHub Pages subpath safe (same rule as BASE above).
  const base = BASE.pathname;
  const reqPath = new URL(req.url).pathname;
  const rel = reqPath.startsWith(base) ? reqPath.slice(base.length) : null;
  if (rel !== null && (rel.startsWith('maps/') || rel.endsWith('maps.json'))) {
    e.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy));
          }
          return res;
        })
        .catch(() => caches.match(req).then(
          (r) => r || new Response('offline — map not cached', { status: 504 }),
        )),
    );
    return;
  }
  e.respondWith(
    caches.match(req).then(
      (hit) => hit || fetch(req).then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      }),
    ),
  );
});