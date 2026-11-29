// Deploy identity for asset URLs.
//
// A deploy is identified by the content hash Vite already put in the entry bundle name
// (`assets/index-adfIdWLR.js`). The page appends it to every art and manifest URL as `?v=` so a
// new bundle never asks for what a previous deploy cached under the same path.
//
// The query alone is not enough on the first revisit after a deploy. The *previous* service
// worker is still in control while the new HTML/JS arrive, it matches its cache by pathname with
// `ignoreSearch: true`, and it stores responses with the query stripped. A `?v=` URL therefore
// still hits the old entry. That worker's one pass-through is its `retry` parameter: `isRetry`
// makes it skip the cache read and go to the network. So while a previous worker is in control,
// every first-load URL also carries `retry=<deploy>`; nothing else about the URL changes and the
// new worker normalises `retry` away again (see cacheKey in public/sw.js).

let cached: string | null = null;

/** True while a service worker from a different deploy controls this page. */
function staleWorkerControls(): boolean {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return false;
  const controller = navigator.serviceWorker.controller?.scriptURL;
  if (!controller) return false;
  try {
    return new URL(controller).searchParams.get('v') !== deployVersion();
  } catch {
    return true;
  }
}

/** The current deploy's id, or `dev` when no hashed entry bundle is in the document. */
export function deployVersion(): string {
  if (cached !== null) return cached;
  if (typeof document !== 'undefined') {
    for (const script of document.querySelectorAll<HTMLScriptElement>('script[type="module"][src]')) {
      const match = /-([A-Za-z0-9_-]{8})\.m?js(?:\?|$)/.exec(script.src);
      if (match) {
        cached = match[1];
        return cached;
      }
    }
  }
  cached = 'dev';
  return cached;
}

/**
 * `url` with `?v=<deploy>` set. `data:`/`blob:` URLs pass through; everything else is resolved
 * against the document base so the result is a stable absolute key for the caches. While an
 * older worker still controls the page, `retry=<deploy>` is added as well: that worker skips
 * its cache for `retry` requests and goes straight to the network.
 */
export function withDeployVersion(url: string): string {
  if (/^(data|blob):/i.test(url)) return url;
  const base =
    typeof document !== 'undefined' && document.baseURI ? document.baseURI : 'http://localhost/';
  const out = new URL(url, base);
  const version = deployVersion();
  out.searchParams.set('v', version);
  if (staleWorkerControls()) out.searchParams.set('retry', version);
  return out.href;
}

/** A public asset path (`assets/...`) pinned to this deploy. */
export function deployAssetUrl(path: string): string {
  return withDeployVersion(path);
}