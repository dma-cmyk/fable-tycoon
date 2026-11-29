// Hand-written service worker for the game shell and its art.
//
// Goals:
//   - Repeat visits paint instantly: the shell and the first-screen art come from cache.
//   - Updates still roll out: cache names carry the build id the page passes as `?v=`; a new
//     deploy installs new caches, activates immediately (`skipWaiting` + `clients.claim`) and
//     deletes the old ones. The running page keeps its own bundle; the next navigation uses
//     the new shell (the page shows a notice instead of reloading mid-game).
//   - A new bundle never reuses an old file: the page appends its deploy id to art and manifest
//     URLs, this worker keys cached entries by the full URL (only the `?retry=` suffix is
//     normalised), and a cache miss revalidates instead of trusting the HTTP cache. The voice
//     and BGM manifests are network-first so even an unversioned request cannot pin an old one.
//   - Voice mp3s (~100 MB) are never precached; they are cached lazily on first play. A tab
//     still running the previous bundle may ask for a clip that this deploy deleted: it gets a
//     404 once, the audio layer marks that line unavailable and stays silent. There is no retry
//     loop here.
//   - Online play is untouched: only same-origin GETs are intercepted. WebSockets/MQTT and
//     WebRTC never reach the fetch handler.
//
// The page disables this worker when `navigator.webdriver` is true (the Playwright online E2E
// harness runs four independent contexts against one preview server and must not share a
// cache) and in Vite dev.

// v2: v1 could store a partial (Range) response for an mp3 under its full URL, which made
// `decodeAudioData` fail for that track on every later visit. Bumping drops those entries.
// v3: voice batches add clips under the same `voice/manifest.json` URL, and that manifest was
// cached here cache-first. Without a bump a returning player kept the old manifest and the new
// lines played silent. Bumping drops the manifest (and the lazily cached mp3s). The manifest is
// now network-first as well, but the bump stays: it also drops clips that were re-recorded.
const MEDIA_VERSION = 'v3';
// v2: v1 could keep an art entry that decoded to nothing (an error page or an empty body served
// with 200), which the stage then replayed on every visit. Bumping drops those entries.
// v3: every sprite/event/hero image was colour-graded for the paper restyle (same paths), so the
// cached copies are stale art, not a cache bug. Bumping drops the pre-grade copies.
// v4: the paper theme also caches the headline webfont and the tiled paper stock (see
// cacheNameFor); bump so the first post-restyle visit cannot serve a half-old asset set.
const ART_VERSION = 'v6';
const OWN_CACHE_PREFIX = 'fable-';
const scopeBase = new URL(self.registration.scope).pathname;
const VERSION = new URL(self.location.href).searchParams.get('v') || 'dev';
const SHELL_CACHE = `fable-shell-${VERSION}`;
const ART_CACHE = `fable-art-${ART_VERSION}-${VERSION}`;
const MEDIA_CACHE = `fable-media-${MEDIA_VERSION}`;
const KEEP = new Set([SHELL_CACHE, ART_CACHE, MEDIA_CACHE]);
/** Never worth a round trip; the network stays authoritative. */
const BYPASS = /\/(sw\.js|sw-manifest\.json)$/;
/** Manifests are small and gate every later clip: always revalidate them while online. */
const MANIFEST = /\/(?:voice\/manifest\.json|bgm\/bgm\.json)$/;
const MANIFEST_TIMEOUT_MS = 2500;

const SHELL_FILES = ['', 'index.html'];

async function precacheShell() {
  const cache = await caches.open(SHELL_CACHE);
  await Promise.all(
    SHELL_FILES.map(async (rel) => {
      const url = new URL(`${scopeBase}${rel}`, self.location.origin).href;
      try {
        const res = await fetch(new Request(url, { cache: 'reload' }));
        if (res.ok) await cache.put(url, res);
      } catch {
        // A failed shell entry must not abort activation; the network still serves it.
      }
    }),
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(precacheShell().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // Only this app's namespaces. Another app on the same origin may keep its caches.
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((name) => name.startsWith(OWN_CACHE_PREFIX) && !KEEP.has(name))
          .map((name) => caches.delete(name)),
      );
      await self.clients.claim();
    })(),
  );
});

/**
 * The page posts the URLs it just decoded, so a first visit ends with the critical art
 * already cached for the next one without downloading anything twice.
 */
self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || data.type !== 'warm' || !Array.isArray(data.urls)) return;
  event.waitUntil(
    (async () => {
      const cache = await caches.open(ART_CACHE);
      for (const url of data.urls.slice(0, 400)) {
        const absolute = new URL(url, self.location.origin).href;
        if (!absolute.startsWith(self.location.origin + scopeBase)) continue;
        if (await cache.match(absolute)) continue;
        try {
          const res = await fetch(absolute, { cache: 'no-cache' });
          if (res.ok) await cache.put(absolute, res);
        } catch {
          // Warming is best effort.
        }
      }
    })(),
  );
});

function cacheNameFor(pathname) {
  if (pathname.includes('/assets/voice/') || pathname.includes('/assets/bgm/') || pathname.includes('/assets/sfx/')) {
    return MEDIA_CACHE;
  }
  if (pathname.includes('/assets/') || pathname.includes('/fonts/')) return ART_CACHE;
  return null;
}

/**
 * Cache key for a request.
 *
 * The deploy version (`?v=`) stays in the key: that is what keeps two deploys' entries apart
 * inside one cache and lets an old tab keep reading what its own bundle asked for. Only the
 * `imageFallback` retry suffix is dropped, so a retry reaches the entry stored by the first
 * attempt instead of growing one entry per attempt.
 */
function cacheKey(request) {
  const url = new URL(request.url);
  if (!url.searchParams.has('retry')) return url.href;
  url.searchParams.delete('retry');
  return url.href;
}

/** A retry from `imageFallback` (`?retry=N`) must not be answered by an older cached failure. */
function isRetry(request) {
  return new URL(request.url).searchParams.has('retry');
}

/** A response worth replaying later: complete, same-origin, and not an empty body. */
function cacheable(request, res) {
  if (res.status !== 200 || !res.ok || res.type === 'opaque') return false;
  // A `Range` request answers 206 (partial) or a 200 of the whole file; storing the partial under
  // this URL would replay a truncated mp3 to a later full read.
  if (request.headers.has('range')) return false;
  // An error page or an empty body can be served with 200. Replaying it makes an image decode to
  // nothing ("the event art does not show"), so it is never kept.
  const length = res.headers.get('content-length');
  if (length !== null && Number(length) === 0) return false;
  return true;
}

/**
 * A cache miss revalidates instead of taking whatever the HTTP cache holds. After a deploy the
 * browser can still have the previous deploy's response for the same URL within its freshness
 * window; `no-cache` forces the conditional request, and a 304 still answers with the current
 * body. Offline the fetch rejects and the caller falls back to this worker's own cache.
 */
function fetchFresh(request) {
  return fetch(request, { cache: 'no-cache' });
}

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const key = cacheKey(request);
  const versioned = new URL(request.url).searchParams.has('v');
  // A retry skips the cache read: the whole point is to get past a bad entry for this URL.
  if (!isRetry(request)) {
    const hit = await cache.match(key);
    // A versioned URL means "this exact file of this build": the entry can be replayed forever.
    // An unversioned one (CSS background textures, `index.html` preloads) has no build identity,
    // so its entry is only the fallback for a failed network call, never the answer while online.
    if (hit && versioned) return hit;
    if (hit) {
      try {
        const fresh = await fetchFresh(request);
        if (cacheable(request, fresh)) cache.put(key, fresh.clone()).catch(() => undefined);
        return fresh;
      } catch {
        return hit;
      }
    }
  }
  const res = await fetchFresh(request);
  if (cacheable(request, res)) {
    cache.put(key, res.clone()).catch(() => undefined);
  }
  return res;
}

/**
 * Manifests: network first, cached copy only when the network is slow or absent. The page also
 * versions these URLs, but a manifest can be added to within one deploy (a voice batch) and an
 * old tab may still ask for the unversioned URL, so revalidation is the durable rule.
 */
async function manifestRequest(request, cacheName) {
  const cache = await caches.open(cacheName);
  const key = cacheKey(request);
  const network = fetchFresh(request).then((res) => {
    if (cacheable(request, res)) {
      cache.put(key, res.clone()).catch(() => undefined);
    }
    return res;
  });
  const timeout = new Promise((resolve) => setTimeout(resolve, MANIFEST_TIMEOUT_MS, null));
  const first = await Promise.race([network.catch(() => null), timeout]);
  if (first) return first;
  const hit = await cache.match(key);
  return hit ?? network;
}

/**
 * Documents: network first, so a reload always picks up a new deploy (the hashed bundle it names
 * then comes through the asset caches). The cached shell is only the offline / slow-network
 * fallback: if the network has not answered within SHELL_TIMEOUT_MS, the cached copy is served.
 * (Cache-first here kept players on the previous build until a second reload.)
 */
const SHELL_TIMEOUT_MS = 3500;

async function shellRequest(request) {
  const cache = await caches.open(SHELL_CACHE);
  const network = fetch(request).then((res) => {
    if (res.ok) cache.put(request, res.clone()).catch(() => undefined);
    return res;
  });
  const timeout = new Promise((resolve) => setTimeout(resolve, SHELL_TIMEOUT_MS, null));
  const first = await Promise.race([network.catch(() => null), timeout]);
  if (first) return first;
  const hit = await cache.match(request, { ignoreSearch: true });
  return hit ?? network;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (BYPASS.test(url.pathname)) return;

  const assetCache = cacheNameFor(url.pathname);
  if (assetCache) {
    const run = MANIFEST.test(url.pathname)
      ? manifestRequest(request, assetCache)
      : cacheFirst(request, assetCache);
    event.respondWith(
      run.catch(async () => {
        // Same key only: an older query generation must never answer a newer one offline.
        const cache = await caches.open(assetCache);
        const hit = await cache.match(cacheKey(request));
        return hit ?? new Response('', { status: 504, statusText: 'offline' });
      }),
    );
    return;
  }

  if (request.destination === 'document' || url.pathname.endsWith('/')) {
    event.respondWith(shellRequest(request).catch(() => fetch(request)));
  }
});