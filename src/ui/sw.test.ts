// Model test for the service worker (public/sw.js) and for the escape hatch the page uses while
// the previous worker still controls it.
//
// The worker runs in Node's `vm` against an in-memory Cache Storage and a scripted network.
// Release-boundary cases covered:
//   - install precaches the HTML *and* the entry JS/CSS it names, and only then skipWaits;
//   - a failed shell precache leaves the previous build active (no skipWaiting);
//   - offline, the cached entry bundle still answers 200 (the regression this guards);
//   - activate keeps the previous shell generation, drops older art/media, and never touches
//     another app's cache;
//   - versioned URLs are keyed exactly, unversioned assets revalidate, manifests go network-first;
//   - the real 54c788a worker ignores `?v=` (ignoreSearch) but passes `?retry=` to the network,
//     which is why the page adds that parameter during the hand-over.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

const NEW_SW = fileURLToPath(new URL('../../public/sw.js', import.meta.url));
const OLD_SW = fileURLToPath(new URL('../../tests/fixtures/sw-54c788a.js', import.meta.url));
const NEW_SOURCE = readFileSync(process.env.SW_SOURCE ?? NEW_SW, 'utf8');
const OLD_SOURCE = readFileSync(OLD_SW, 'utf8');

const ORIGIN = 'https://fable.test';
const SCOPE = `${ORIGIN}/app/`;
const ART_URL = `${SCOPE}assets/chars/momotaro.webp`;
const MANIFEST_URL = `${SCOPE}assets/voice/manifest.json`;
const HTML_URL = `${SCOPE}index.html`;
// The entry hash is the deploy id the worker is registered with (`sw.js?v=NEWBUILD`).
const ENTRY_JS = `${SCOPE}assets/index-NEWBUILD.js`;
const ENTRY_CSS = `${SCOPE}assets/index-NEWBUILD.css`;

class MemoryCache {
  readonly entries = new Map<string, Response>();

  constructor(readonly name: string) {}

  async match(
    request: Request | string,
    options?: { ignoreSearch?: boolean },
  ): Promise<Response | undefined> {
    const key = typeof request === 'string' ? request : request.url;
    const direct = this.entries.get(key);
    if (direct || !options?.ignoreSearch) return direct?.clone();
    // Cache storage's `ignoreSearch` compares pathnames only (54c788a relied on this).
    const target = new URL(key);
    for (const [stored, response] of this.entries) {
      const other = new URL(stored);
      if (other.origin === target.origin && other.pathname === target.pathname) return response.clone();
    }
    return undefined;
  }

  async put(request: Request | string, response: Response): Promise<void> {
    this.entries.set(typeof request === 'string' ? request : request.url, response.clone());
  }

  async delete(request: Request | string): Promise<boolean> {
    return this.entries.delete(typeof request === 'string' ? request : request.url);
  }
}

class MemoryCacheStorage {
  readonly caches = new Map<string, MemoryCache>();

  async open(name: string): Promise<MemoryCache> {
    let cache = this.caches.get(name);
    if (!cache) {
      cache = new MemoryCache(name);
      this.caches.set(name, cache);
    }
    return cache;
  }

  async keys(): Promise<string[]> {
    return [...this.caches.keys()];
  }

  async has(name: string): Promise<boolean> {
    return this.caches.has(name);
  }

  async delete(name: string): Promise<boolean> {
    return this.caches.delete(name);
  }
}

interface Boot {
  install(): Promise<void>;
  activate(): Promise<void>;
  fetch(url: string): Promise<Response>;
  calls: Array<{ url: string; cache: string | null }>;
  skipWaits: () => number;
}

function boot(
  source: string,
  version: string,
  caches: MemoryCacheStorage,
  reply: (url: string) => Response | null,
): Boot {
  const listeners = new Map<string, Array<(event: Record<string, unknown>) => void>>();
  const calls: Array<{ url: string; cache: string | null }> = [];
  let skipWaits = 0;
  const self = {
    registration: { scope: SCOPE },
    location: new URL(`${SCOPE}sw.js?v=${version}`),
    addEventListener(type: string, handler: (event: Record<string, unknown>) => void): void {
      const list = listeners.get(type) ?? [];
      list.push(handler);
      listeners.set(type, list);
    },
    skipWaiting: async () => {
      skipWaits += 1;
    },
    clients: { claim: async () => undefined },
  };
  const network = async (input: Request | string, init?: RequestInit): Promise<Response> => {
    const request = typeof input === 'string' ? new Request(input) : input;
    calls.push({ url: request.url, cache: init?.cache ?? request.cache ?? null });
    const res = reply(request.url);
    return res ?? new Response('not found', { status: 404 });
  };
  const timer = (fn: () => void, ms: number): unknown => {
    const handle = setTimeout(fn, ms) as unknown as { unref?: () => void };
    handle.unref?.();
    return handle;
  };
  const sandbox: Record<string, unknown> = {
    self,
    caches,
    fetch: network,
    Request,
    Response,
    URL,
    setTimeout: timer,
    clearTimeout,
    console,
  };
  runInNewContext(source, sandbox, { filename: 'sw.js' });

  const dispatch = (type: string): Promise<unknown>[] => {
    const waits: Promise<unknown>[] = [];
    for (const handler of listeners.get(type) ?? []) {
      handler({ waitUntil: (p: Promise<unknown>) => waits.push(p), respondWith: () => undefined });
    }
    return waits;
  };

  return {
    calls,
    skipWaits: () => skipWaits,
    async install(): Promise<void> {
      await Promise.all(dispatch('install'));
    },
    async activate(): Promise<void> {
      await Promise.all(dispatch('activate'));
    },
    async fetch(url: string): Promise<Response> {
      let response: Promise<Response> | undefined;
      for (const handler of listeners.get('fetch') ?? []) {
        handler({
          request: new Request(url),
          waitUntil: () => undefined,
          respondWith: (p: Promise<Response>) => {
            response = p;
          },
        });
      }
      if (!response) throw new Error(`sw did not handle ${url}`);
      return response;
    },
  };
}

const HTML = `<!doctype html><link rel="stylesheet" href="${ENTRY_CSS}"><script type="module" src="${ENTRY_JS}"></script>`;

function shellReply(overrides: Record<string, Response> = {}): (url: string) => Response | null {
  return (url) => {
    if (overrides[url]) return overrides[url];
    if (url === HTML_URL) return new Response(HTML, { headers: { 'content-type': 'text/html' } });
    if (url === ENTRY_JS) return new Response('console.log("entry")', { headers: { 'content-type': 'text/javascript' } });
    if (url === ENTRY_CSS) return new Response('body{}', { headers: { 'content-type': 'text/css' } });
    return null;
  };
}

describe('service worker release boundary', () => {
  it('precaches the HTML and its entry JS/CSS before skipping waiting', async () => {
    const caches = new MemoryCacheStorage();
    const sw = boot(NEW_SOURCE, 'NEWBUILD', caches, shellReply());
    await sw.install();
    const shell = await caches.open('fable-shell-NEWBUILD');
    expect(await (await shell.match(HTML_URL))?.text()).toContain('index-NEWBUILD.js');
    expect(await (await shell.match(ENTRY_JS))?.text()).toContain('entry');
    expect(await (await shell.match(ENTRY_CSS))?.text()).toBe('body{}');
    // No skipWaiting: activation happens naturally once the old clients release the worker.
    expect(sw.skipWaits()).toBe(0);
  });

  it('fails install (so the browser keeps the old worker) when the shell precache fails', async () => {
    const caches = new MemoryCacheStorage();
    const sw = boot(NEW_SOURCE, 'NEWBUILD', caches, (url) =>
      url === ENTRY_JS ? new Response('nope', { status: 500 }) : shellReply()(url),
    );
    // A rejected install promise is what makes the browser discard this worker; swallowing the
    // error would let an incomplete shell activate once the old tabs close.
    await expect(sw.install()).rejects.toThrow(/shell asset failed/);
    expect(await caches.keys()).not.toContain('fable-shell-NEWBUILD');
  });

  it('an update check of the old registration URL never touches the active old shell', async () => {
    // The browser re-fetches `sw.js?v=OLDBUILD`; Pages serves the new file, so the new code runs
    // with VERSION=OLDBUILD while the served document is deploy NEWBUILD.
    const caches = new MemoryCacheStorage();
    const oldShell = await caches.open('fable-shell-OLDBUILD');
    await oldShell.put(HTML_URL, new Response('old html'));
    await oldShell.put(`${SCOPE}assets/index-OLDBUILD.js`, new Response('old entry'));
    const sw = boot(NEW_SOURCE, 'OLDBUILD', caches, (url) =>
      url === ENTRY_JS ? new Response('nope', { status: 500 }) : shellReply()(url),
    );
    await expect(sw.install()).rejects.toThrow(/deploy NEWBUILD, this worker is OLDBUILD/);
    expect(await caches.keys()).toContain('fable-shell-OLDBUILD');
    expect(await (await oldShell.match(HTML_URL))?.text()).toBe('old html');
    expect(await (await oldShell.match(`${SCOPE}assets/index-OLDBUILD.js`))?.text()).toBe('old entry');
  });

  it('answers the entry bundle from the shell cache offline instead of 504', async () => {
    const caches = new MemoryCacheStorage();
    const install = boot(NEW_SOURCE, 'NEWBUILD', caches, shellReply());
    await install.install();
    const offline = boot(NEW_SOURCE, 'NEWBUILD', caches, () => null);
    const res = await offline.fetch(ENTRY_JS);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('entry');
  });

  it('keeps the previous shell generation and removes older art/media and other apps untouched', async () => {
    const caches = new MemoryCacheStorage();
    await (await caches.open('fable-shell-OLDBUILD')).put(HTML_URL, new Response('old html'));
    await (await caches.open('fable-shell-ANCIENT')).put(HTML_URL, new Response('ancient'));
    await (await caches.open('fable-art-v2-OLDBUILD')).put(ART_URL, new Response('old art'));
    await (await caches.open('unrelated-app')).put(`${ORIGIN}/x`, new Response('keep'));
    const meta = await caches.open('fable-meta');
    await meta.put(`${ORIGIN}/__shell-order`, new Response(JSON.stringify(['ANCIENT', 'OLDBUILD'])));
    const sw = boot(NEW_SOURCE, 'NEWBUILD', caches, () => null);
    await sw.activate();
    const names = await caches.keys();
    expect(names).not.toContain('fable-shell-ANCIENT');
    expect(names).not.toContain('fable-art-v2-OLDBUILD');
    expect(names).toContain('unrelated-app');
    // ANCIENT is the oldest and dropped; OLDBUILD (previous) and NEWBUILD are kept.
    expect(names).toContain('fable-shell-OLDBUILD');
    const order = await (await meta.match(`${ORIGIN}/__shell-order`))?.json();
    expect(order).toEqual(['OLDBUILD', 'NEWBUILD']);
  });

  it('never answers a versioned asset from an unversioned (old deploy) cache entry', async () => {
    const caches = new MemoryCacheStorage();
    await (await caches.open('fable-art-v6-OLDBUILD')).put(ART_URL, new Response('OLD-ART'));
    const sw = boot(NEW_SOURCE, 'NEWBUILD', caches, (url) =>
      url.includes('/assets/chars/momotaro.webp') ? new Response('NEW-ART') : null,
    );
    const artCache = await caches.open('fable-art-v6-NEWBUILD');
    await artCache.put(ART_URL, new Response('OLD-UNVERSIONED'));
    const response = await sw.fetch(`${ART_URL}?v=NEWBUILD`);
    expect(await response.text()).toBe('NEW-ART');
    expect(sw.calls.at(-1)).toEqual({ url: `${ART_URL}?v=NEWBUILD`, cache: 'no-cache' });
  });

  it('revalidates an unversioned asset while online and keeps the cached copy offline', async () => {
    const caches = new MemoryCacheStorage();
    const art = await caches.open('fable-art-v6-NEWBUILD');
    const texture = `${SCOPE}assets/ui/paper-grain.webp`;
    await art.put(texture, new Response('OLD-TEXTURE'));
    let online = true;
    const sw = boot(NEW_SOURCE, 'NEWBUILD', caches, (url) => {
      if (url !== texture) return null;
      if (!online) throw new TypeError('offline');
      return new Response('NEW-TEXTURE');
    });
    expect(await (await sw.fetch(texture)).text()).toBe('NEW-TEXTURE');
    online = false;
    expect(await (await sw.fetch(texture)).text()).toBe('NEW-TEXTURE');
  });

  it('revalidates the voice manifest and falls back to the cached copy offline', async () => {
    const caches = new MemoryCacheStorage();
    const media = await caches.open('fable-media-v3');
    await media.put(`${MANIFEST_URL}?v=NEWBUILD`, new Response('OLD-MANIFEST'));
    let online = true;
    const sw = boot(NEW_SOURCE, 'NEWBUILD', caches, (url) => {
      if (!url.includes('/assets/voice/manifest.json')) return null;
      if (!online) throw new TypeError('offline');
      return new Response('NEW-MANIFEST');
    });
    expect(await (await sw.fetch(`${MANIFEST_URL}?v=NEWBUILD`)).text()).toBe('NEW-MANIFEST');
    online = false;
    expect(await (await sw.fetch(`${MANIFEST_URL}?v=NEWBUILD`)).text()).toBe('NEW-MANIFEST');
  });

  it('the 54c788a worker ignores ?v= but lets ?retry= through to the network', async () => {
    const caches = new MemoryCacheStorage();
    const old = await caches.open('fable-art-v2-OLDBUILD');
    await old.put(ART_URL, new Response('OLD-ART'));
    const legacy = boot(OLD_SOURCE, 'OLDBUILD', caches, (url) =>
      url.includes('retry') ? new Response('NEW-ART') : null,
    );
    expect(await (await legacy.fetch(`${ART_URL}?v=NEWBUILD`)).text()).toBe('OLD-ART');
    expect(await (await legacy.fetch(`${ART_URL}?v=NEWBUILD&retry=NEWBUILD`)).text()).toBe('NEW-ART');
    expect(legacy.calls.at(-1)?.url).toBe(`${ART_URL}?v=NEWBUILD&retry=NEWBUILD`);
  });
});