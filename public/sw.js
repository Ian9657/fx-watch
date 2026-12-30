// Offline copy of the app. Online, everything comes from the network as
// usual and a copy is kept; offline, the copy is served, so the app still
// opens and shows the last prices. Copies of API answers are marked with an
// X-Offline header (when they were saved) so the page can say they're old,
// and an X-Key header (a SHA-256 of the password they were fetched with), so
// offline they're only given back to the same password.
// Renamed when what's kept changes shape; older copies are deleted on activate.
const CACHE = 'fx-watch-3';
const SHELL = [
  '/', '/style.css', '/manifest.webmanifest', '/icon-180.png',
  '/js/app.js', '/js/shared.js', '/js/dial.js', '/js/tape.js', '/js/back.js', '/js/sheet.js', '/js/demo.js', '/js/lock.js', '/js/spring.js', '/js/series.js',
  '/fonts/cinzel-700.woff2', '/fonts/cormorant-garamond.woff2', '/fonts/playfair-display-700.woff2', '/fonts/special-elite.woff2',
];

self.addEventListener('install', event => {
  // Straight from the server, not the browser's cache, which may be stale.
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL.map(url => new Request(url, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => event.waitUntil(
  caches.keys()
    .then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key))))
    .then(() => self.clients.claim()),
));

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== location.origin) return;
  event.respondWith(fromNetwork(event.request, url.pathname.startsWith('/api/')));
});

async function fromNetwork(request, isApi) {
  const cache = await caches.open(CACHE);
  try {
    // Always check with the server (a 304 is cheap), so a stale copy in the
    // browser's own cache can't be served after a deploy. A page load must
    // be fetched as it came.
    const response = await fetch(request.mode === 'navigate' ? request : new Request(request, { cache: 'no-cache' }));
    if (isApi && response.status === 401) {
      // The password was refused (wrong, or changed on the server): drop
      // every saved answer, so none is shown offline under a password that
      // no longer opens the app.
      await Promise.all((await cache.keys()).filter(saved => new URL(saved.url).pathname.startsWith('/api/')).map(saved => cache.delete(saved)));
    } else if (response.ok) {
      const copy = response.clone();
      if (isApi) {
        // Note when it was saved, for the page to show if it's used offline,
        // and which password fetched it.
        const headers = new Headers(copy.headers);
        headers.set('X-Offline', String(Date.now()));
        headers.set('X-Key', await keyOf(request));
        await cache.put(request, new Response(await copy.blob(), { status: copy.status, headers }));
      } else {
        await cache.put(request, copy);
      }
    }
    return response;
  } catch (err) {
    // Ignore the query: /api/rates?since= changes every day.
    const saved = await cache.match(request, { ignoreSearch: true });
    if (saved && isApi && saved.headers.get('X-Key') !== await keyOf(request)) {
      // Another password: answer as the server would, so the page stays shut.
      return Response.json({ error: 'Locked' }, { status: 401, headers: { 'Cache-Control': 'no-store' } });
    }
    if (saved) return saved;
    throw err;
  }
}

// The password's SHA-256 in hex, never the password itself.
async function keyOf(request) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(request.headers.get('Authorization') || ''));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}
