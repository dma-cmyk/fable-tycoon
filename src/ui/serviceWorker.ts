// Service-worker registration, cache warm-up and update handling.
//
// Rules:
//   - Dev: never register. Vite serves unbundled modules and a cached shell would hide edits.
//   - Automated browsers (`navigator.webdriver`): never register. The Playwright online E2E
//     harness runs four independent contexts against one preview server, and a shared worker
//     cache would leak state between them. This is the test-safe choice and costs nothing in
//     production.
//   - Production: register at the app's base path, versioned by the emitted bundle hash,
//     before the first art request.
//
// Updates: the new worker takes over as soon as it installs (`skipWaiting` + `clients.claim`)
// and the page shows a one-line notice instead of reloading under a running game. The new
// shell is used on the next navigation, so a deploy rolls out without interrupting play.
//
// The first revisit after a deploy is special: the *old* worker is still in control when the
// new HTML and JS arrive, and it answers art/manifests cache-first by pathname (its
// `ignoreSearch` match cannot be escaped with a `?v=` URL). Chromium may also keep that old
// worker active for a while if one of its clients is still busy fetching. So before the new
// bundle loads a single asset, `prepareServiceWorker` deletes this app's caches from previous
// deploys. The old worker then has nothing stale to return, every URL the new bundle asks for
// is versioned, and the new worker installs/activates/claims in the background. Nothing is
// reloaded: the same page keeps running, now against fresh caches.

import { deployVersion } from './assetVersion';

const NOTICE_TEXT = '新しい世界地図が届きました。次の読み込みで最新になります。';
/** Art and media are the stale-content risk during a hand-over. Shell caches stay: they are
 *  network-first and are the offline fallback until the new worker activates. */
const STALE_ASSET_CACHE = /^fable-(?:art|media)-/;

/** Art the current visit has decoded; handed to the worker so visit #2 is already cached. */
const warmed: string[] = [];
const warmedSet = new Set<string>();

export function rememberWarmedUrl(url: string): void {
  if (warmedSet.has(url) || warmed.length >= 400) return;
  warmedSet.add(url);
  warmed.push(url);
}

let notice = (text: string): void => {
  // Until the app hands its toast host over, keep the message in the console.
  console.info(text);
};

/** The app hands its toast host over so SW notices surface in the normal UI. */
export function setServiceWorkerNotice(fn: (text: string) => void): void {
  notice = fn;
}

/** Worker version from a `sw.js?v=` URL; null when absent or unparseable. */
function workerVersion(scriptUrl: string | null | undefined): string | null {
  if (!scriptUrl) return null;
  try {
    return new URL(scriptUrl).searchParams.get('v');
  } catch {
    return null;
  }
}

/**
 * True when this page is controlled by a worker from an older deploy. A page with no controller
 * is a first visit: there is no old cache to get past and registering immediately is safe.
 */
export function isUpdateTakeoverNeeded(
  controllerUrl: string | null | undefined,
  version: string,
): boolean {
  if (!controllerUrl) return false;
  return workerVersion(controllerUrl) !== version;
}

/**
 * Drop this app's art and voice caches. Their names carry either the old build id or an older
 * media revision; the old worker would keep answering from them until the new worker activates.
 * Shell caches are kept: documents are network-first, and the previous shell is the offline
 * fallback for the short (occasionally longer) window before activation.
 */
async function flushPreviousCaches(): Promise<void> {
  if (typeof caches === 'undefined') return;
  try {
    const names = await caches.keys();
    await Promise.all(
      names.filter((name) => STALE_ASSET_CACHE.test(name)).map((name) => caches.delete(name)),
    );
  } catch {
    // Cache Storage can be unavailable (private mode, a torn-down profile). The versioned URLs
    // and the incoming worker are still the primary defence; this flush is the second one.
  }
}

let preparation: Promise<void> | null = null;

/**
 * Registers the worker and resolves once the new bundle may load art: after this deploy's
 * previous caches are gone. It never rejects and never waits for the worker to activate — a
 * busy old tab can delay `skipWaiting` activation, but with its caches already flushed that
 * delay no longer matters.
 */
export function prepareServiceWorker(): Promise<void> {
  preparation ??= startServiceWorker();
  return preparation;
}

async function startServiceWorker(): Promise<void> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  if (import.meta.env.DEV || navigator.webdriver) return;

  const sw = navigator.serviceWorker;
  const version = deployVersion();
  const base = new URL(import.meta.env.BASE_URL, location.href);
  const swUrl = new URL('sw.js', base);
  swUrl.searchParams.set('v', version);

  // A worker from a newer deploy that lands while the game runs: announce it, never reload.
  // Our own install/update has the same version, so its controllerchange stays quiet.
  sw.addEventListener('controllerchange', () => {
    if (workerVersion(sw.controller?.scriptURL) !== version) notice(NOTICE_TEXT);
  });

  // Start the install in parallel with the cache flush. Whichever finishes first, no previous
  // deploy's response can be served to this bundle.
  const registration = sw.register(swUrl.href, { scope: base.pathname }).catch(() => null);
  if (isUpdateTakeoverNeeded(sw.controller?.scriptURL, version)) {
    await flushPreviousCaches();
  }
  await registration;
}

/** Hands this visit's decoded art URLs to the active worker (first-visit warm-up). */
export function warmServiceWorkerCache(): void {
  if (warmed.length === 0) return;
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  if (import.meta.env.DEV || navigator.webdriver) return;
  const sw = navigator.serviceWorker;
  const version = deployVersion();
  const post = (): boolean => {
    if (workerVersion(sw.controller?.scriptURL) !== version) return false;
    const urls = [...warmed];
    void sw.ready
      .then((registration) => {
        registration.active?.postMessage({ type: 'warm', urls });
      })
      .catch(() => undefined);
    return true;
  };
  // The art may have finished while the old worker was still in charge. Post to the new worker
  // as soon as it claims this page, or the old worker's cache would be the only copy.
  if (!post()) {
    const onChange = (): void => {
      if (post()) sw.removeEventListener('controllerchange', onChange);
    };
    sw.addEventListener('controllerchange', onChange);
  }
}