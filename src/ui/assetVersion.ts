// Deploy identity for asset URLs.
//
// A deploy is identified by the content hash Vite already put in the entry bundle name
// (`assets/index-adfIdWLR.js`). The page appends it to every art and manifest URL as `?v=`.
// That matters on the first visit after a deploy: the *old* service worker is still in
// control while the new HTML and JS arrive, and it matches cached art by pathname with
// `ignoreSearch`, so a version in the pathname would be the only thing it could not collapse.
// The query cannot beat that worker on its own; `prepareServiceWorker` additionally waits for
// the new worker to take over before the game loads art. The query then keeps the new bundle
// off any old HTTP/preload cache entry for the unversioned URL the document itself preloaded.

let cached: string | null = null;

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
 * against the document base so the result is a stable absolute key for the caches.
 */
export function withDeployVersion(url: string): string {
  if (/^(data|blob):/i.test(url)) return url;
  const base =
    typeof document !== 'undefined' && document.baseURI ? document.baseURI : 'http://localhost/';
  const out = new URL(url, base);
  out.searchParams.set('v', deployVersion());
  return out.href;
}

/** A public asset path (`assets/...`) pinned to this deploy. */
export function deployAssetUrl(path: string): string {
  return withDeployVersion(path);
}