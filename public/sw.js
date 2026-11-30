// Hand-written service worker for the game shell and its art.
//
// Goals:
//   - Repeat visits paint instantly: the shell and the first-screen art come from cache.
//   - Updates roll out without leaving a half-cached build: a new worker precaches the HTML
//     *and every JS/CSS file that HTML names* before it calls `skipWaiting`. If any of those
//     fetches fails, it stays waiting and the previous build keeps serving. Activation deletes
//     older caches but keeps the previous shell generation, so an old tab can still boot
//     offline for one update.
//   - A new bundle never reuses an old file: the page appends its deploy id to art and manifest
//     URLs, this worker keys cached entries by the full URL (only the `?retry=` suffix is
//     normalised), and a cache miss revalidates instead of trusting the HTTP cache. The voice
//     and BGM manifests are network-first so even an unversioned request cannot pin an old one.
//     While a previous worker still controls the page, the page also adds the old worker's own
//     `retry` pass-through to its first-load URLs (see src/ui/assetVersion.ts): that worker
//     matches its cache by pathname with `ignoreSearch`, so `?v=` alone cannot escape it.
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
// v5/v6: event and sprite regrades.
// v7: card illustrations (assets/cards/<id>.webp) joined the art cache; they are loaded on
// demand (hand, shelf, F13), so bump to start the post-card deploy from a clean art cache.
const ART_VERSION = 'v7';
const OWN_CACHE_PREFIX = 'fable-';
const META_CACHE = 'fable-meta';
const SHELL_ORDER_KEY = '__shell-order';
const scopeBase = new URL(self.registration.scope).pathname;
const VERSION = new URL(self.location.href).searchParams.get('v') || 'dev';
const SHELL_CACHE = `fable-shell-${VERSION}`;
const ART_CACHE = `fable-art-${ART_VERSION}-${VERSION}`;
const MEDIA_CACHE = `fable-media-${MEDIA_VERSION}`;
const KEEP = new Set([SHELL_CACHE, ART_CACHE, MEDIA_CACHE, META_CACHE]);
/** Never worth a round trip; the network stays authoritative. */
const BYPASS = /\/(sw\.js|sw-manifest\.json)$/;
/** Manifests are small and gate every later clip: always revalidate them while online. */
const MANIFEST = /\/(?:voice\/manifest\.json|bgm\/bgm\.json)$/;
const MANIFEST_TIMEOUT_MS = 2500;
/** The hashed entry bundle and its stylesheet: content-addressed, so shell-cached forever. */
const ENTRY_ASSET = /\/assets\/index-[\w-]+\.(?:js|css)$/;

/**
 * JS/CSS files named by the document: the entry module, modulepreload chunks and the built
 * stylesheet. Images/fonts stay out of the mandatory set; a missing one only degrades a
 * decoration, while a missing script means the offline page cannot boot at all.
 */
function shellAssetUrls(html) {
  const urls = new Set();
  const attr = /(?:src|href)\s*=\s*["']([^"']+)["']/g;
  let match;
  while ((match = attr.exec(html))) {
    const raw = match[1];
    if (!raw || raw.startsWith('data:') || raw.startsWith('#')) continue;
    const url = new URL(raw, self.registration.scope);
    if (url.origin !== self.location.origin) continue;
    if (!/\.(?:js|css)$/.test(url.pathname)) continue;
    urls.add(url.href);
  }
  return [...urls];
}

/** The deploy id of an HTML document: the hash of its module entry, as `deployVersion()` reads it. */
function documentVersion(html) {
  const match = /<script[^>]*type=["']module["'][^>]*src=["'][^"']*-([A-Za-z0-9_-]{8})\.m?js["']/.exec(html);
  return match ? match[1] : null;
}

/**
 * Fetch the document and everything needed to boot it offline, into this build's shell cache.
 * Throws on any failure: install then fails and the browser keeps the working worker.
 *
 * The served `sw.js` is always the newest file, but `VERSION` comes from the URL this worker was
 * registered with. When the browser update-checks an *old* registration URL (`sw.js?v=<old>`),
 * this code runs with the old `VERSION` while Pages serves the new document: `SHELL_CACHE` is
 * then the active old worker's own cache. So the document's deploy id must equal `VERSION`
 * before anything is written, and only a cache this install started writing is ever deleted.
 */
async function precacheShell() {
  const docUrl = new URL(`${scopeBase}index.html`, self.location.origin).href;
  const scopeUrl = new URL(scopeBase, self.location.origin).href;
  const res = await fetch(new Request(docUrl, { cache: 'reload' }));
  if (!res.ok) throw new Error(`shell document failed (${res.status})`);
  const html = await res.text();
  const docVersion = documentVersion(html);
  if (VERSION !== 'dev' && docVersion !== VERSION) {
    throw new Error(`shell document is deploy ${docVersion}, this worker is ${VERSION}`);
  }
  const assets = shellAssetUrls(html);
  if (!assets.some((url) => ENTRY_ASSET.test(new URL(url).pathname))) {
    throw new Error('shell document names no entry bundle');
  }
  // Fetch everything before the first write, so a failed asset never leaves a partial shell.
  const fetched = [];
  for (const url of assets) {
    const asset = await fetch(new Request(url, { cache: 'reload' }));
    if (!asset.ok) throw new Error(`shell asset failed (${asset.status}): ${url}`);
    fetched.push([url, asset]);
  }
  const existed = await caches.has(SHELL_CACHE);
  const cache = await caches.open(SHELL_CACHE);
  const copy = () => new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
  try {
    for (const [url, asset] of fetched) await cache.put(url, asset);
    await cache.put(docUrl, copy());
    await cache.put(scopeUrl, copy());
  } catch (error) {
    // Quota or storage failure mid-write: drop the half-written shell, but only if it is ours.
    if (!existed) await caches.delete(SHELL_CACHE);
    throw error;
  }
}

// Install deliberately does NOT call skipWaiting(). Activation waits until the page that owns
// the previous worker navigates away (or closes); doing it mid-flight can wedge a navigation
// that the old worker is still answering. The page never depends on an immediate takeover —
// its first-load URLs already bypass the old worker's cache — so the natural lifecycle is both
// safer and sufficient. The full shell is precached above before this worker can ever activate:
// a failed precache must reject `waitUntil`, which makes the browser discard this worker and
// keep the working old one (a swallowed error would let an incomplete shell activate later).
self.addEventListener('install', (event) => {
  // A rejected install makes the browser discard this worker and keep the working old one; a
  // swallowed error would let an incomplete shell activate once the old tabs close.
  event.waitUntil(precacheShell());
});

/** Records the shell generations this profile has; only the newest two are kept. */
async function recordShellGeneration() {
  const meta = await caches.open(META_CACHE);
  const key = new URL(SHELL_ORDER_KEY, self.location.origin).href;
  let order = [];
  try {
    const res = await meta.match(key);
    if (res) order = await res.json();
  } catch {
    order = [];
  }
  if (!Array.isArray(order)) order = [];
  order = [...order.filter((version) => version !== VERSION), VERSION].slice(-2);
  await meta.put(key, new Response(JSON.stringify(order), { headers: { 'content-type': 'application/json' } }));
  return new Set(order.map((version) => `fable-shell-${version}`));
}

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keepShells = await recordShellGeneration();
      // Only this app's namespaces. Another app on the same origin may keep its caches.
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((name) => name.startsWith(OWN_CACHE_PREFIX) && !KEEP.has(name) && !keepShells.has(name))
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
        const key = cacheKey({ url: absolute });
        if (await cache.match(key)) continue;
        try {
          const res = await fetch(absolute, { cache: 'no-cache' });
          if (res.ok) await cache.put(key, res);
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
 * `retry` suffix is dropped (the page uses it as the previous worker's cache pass-through, and
 * `imageFallback` as a cache-buster), so neither grows one entry per attempt.
 */
function cacheKey(request) {
  const url = new URL(request.url);
  if (!url.searchParams.has('retry')) return url.href;
  url.searchParams.delete('retry');
  return url.href;
}

/** A `?retry=` request bypasses this worker's cache read just as it did in the previous one. */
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

/** The entry bundle/stylesheet: content-addressed, so its shell-cache entry is always correct. */
async function entryRequest(request) {
  const cache = await caches.open(SHELL_CACHE);
  const key = new URL(request.url);
  key.search = '';
  const hit = await cache.match(key.href);
  if (hit) return hit;
  const res = await fetchFresh(request);
  if (cacheable(request, res)) cache.put(key.href, res.clone()).catch(() => undefined);
  return res;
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

  if (ENTRY_ASSET.test(url.pathname)) {
    event.respondWith(
      entryRequest(request).catch(async () => {
        const cache = await caches.open(SHELL_CACHE);
        const key = new URL(request.url);
        key.search = '';
        return (await cache.match(key.href)) ?? new Response('', { status: 504, statusText: 'offline' });
      }),
    );
    return;
  }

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