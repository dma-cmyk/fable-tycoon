// Model test for the hand-written service worker (public/sw.js).
//
// The worker runs inside Node's `vm` against an in-memory Cache Storage and a scripted network.
// It reproduces the release-boundary finding: the previous worker answers art and the voice
// manifest from its caches while the new bundle runs, and this deploy's worker must (a) key
// versioned URLs exactly, (b) revalidate on a miss instead of trusting the HTTP cache,
// (c) serve manifests network-first, and (d) delete only this app's `fable-` caches.
//
// `SW_SOURCE` points the same assertions at another build of the worker; pointed at the
// pre-fix `public/sw.js` the versioned-URL, manifest and cache-prefix cases fail.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

const DEFAULT_SW = fileURLToPath(new URL('../../public/sw.js', import.meta.url));
const SOURCE = readFileSync(process.env.SW_SOURCE ?? DEFAULT_SW, 'utf8');

const ORIGIN = 'https://fable.test';
const SCOPE = `${ORIGIN}/app/`;
const ART_URL = `${SCOPE}assets/chars/momotaro.webp`;
const MANIFEST_URL = `${SCOPE}assets/voice/manifest.json`;

class MemoryCache {
  readonly entries = new Map<string, Response>();

  constructor(readonly name: string) {}

  async match(request: Request | string): Promise<Response | undefined> {
    const key = typeof request === 'string' ? request : request.url;
    const hit = this.entries.get(key);
    return hit?.clone();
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

  async delete(name: string): Promise<boolean> {
    return this.caches.delete(name);
  }

  async match(request: Request | string): Promise<Response | undefined> {
    for (const cache of this.caches.values()) {
      const hit = await cache.match(request);
      if (hit) return hit;
    }
    return undefined;
  }
}

interface NetworkCall {
  url: string;
  cache: string | null;
}

interface Boot {
  activate(): Promise<void>;
  fetch(url: string): Promise<Response>;
  calls: NetworkCall[];
}

function boot(
  version: string,
  caches: MemoryCacheStorage,
  reply: (url: string) => Response | null,
): Boot {
  const listeners = new Map<string, Array<(event: Record<string, unknown>) => void>>();
  const calls: NetworkCall[] = [];
  const self = {
    registration: { scope: SCOPE },
    location: new URL(`${SCOPE}sw.js?v=${version}`),
    addEventListener(type: string, handler: (event: Record<string, unknown>) => void): void {
      const list = listeners.get(type) ?? [];
      list.push(handler);
      listeners.set(type, list);
    },
    skipWaiting: async () => undefined,
    clients: { claim: async () => undefined },
  };
  const network = async (input: Request | string, init?: RequestInit): Promise<Response> => {
    const request = typeof input === 'string' ? new Request(input) : input;
    const cache = init?.cache ?? request.cache ?? null;
    calls.push({ url: request.url, cache });
    const res = reply(request.url);
    if (!res) return new Response('not found', { status: 404 });
    return res;
  };
  // Keep the worker's 2.5 s manifest timeout from holding the test process open.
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
  runInNewContext(SOURCE, sandbox, { filename: 'sw.js' });

  const dispatch = (type: string, event: Record<string, unknown>): Promise<unknown>[] => {
    const waits: Promise<unknown>[] = [];
    for (const handler of listeners.get(type) ?? []) {
      handler({ ...event, waitUntil: (p: Promise<unknown>) => waits.push(p) });
    }
    return waits;
  };

  return {
    calls,
    async activate(): Promise<void> {
      await Promise.all(dispatch('activate', { respondWith: () => undefined }));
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

describe('service worker release boundary', () => {
  it('never answers a versioned asset from an unversioned (old deploy) cache entry', async () => {
    const caches = new MemoryCacheStorage();
    await (await caches.open('fable-art-v6-OLDBUILD')).put(ART_URL, new Response('OLD-ART'));
    await (await caches.open('other-app-cache')).put(`${ORIGIN}/other.txt`, new Response('keep'));

    const sw = boot('NEWBUILD', caches, (url) => {
      if (url.includes('/assets/chars/momotaro.webp')) return new Response('NEW-ART');
      return null;
    });
    await sw.activate();

    // The old deploy's caches are gone; another app's cache on the same origin survives.
    expect(await caches.keys()).toEqual(['other-app-cache']);

    // An old tab still running the previous bundle warms the unversioned key under the new
    // worker. The new bundle's versioned request must not match it (the old worker used
    // `ignoreSearch: true` here and did).
    const artCache = await caches.open('fable-art-v6-NEWBUILD');
    await artCache.put(ART_URL, new Response('OLD-UNVERSIONED'));

    const response = await sw.fetch(`${ART_URL}?v=NEWBUILD`);
    expect(await response.text()).toBe('NEW-ART');
    expect(sw.calls.at(-1)).toEqual({ url: `${ART_URL}?v=NEWBUILD`, cache: 'no-cache' });
    expect(await (await artCache.match(`${ART_URL}?v=NEWBUILD`))?.text()).toBe('NEW-ART');
  });

  it('keeps the cache-busting retry suffix out of the stored key', async () => {
    const caches = new MemoryCacheStorage();
    const sw = boot('NEWBUILD', caches, () => new Response('NEW-ART'));
    const artCache = await caches.open('fable-art-v6-NEWBUILD');
    await artCache.put(ART_URL, new Response('OLD-UNVERSIONED'));

    const response = await sw.fetch(`${ART_URL}?v=NEWBUILD&retry=1`);
    expect(await response.text()).toBe('NEW-ART');
    expect(sw.calls.at(-1)).toEqual({ url: `${ART_URL}?v=NEWBUILD&retry=1`, cache: 'no-cache' });
    expect(await (await artCache.match(`${ART_URL}?v=NEWBUILD`))?.text()).toBe('NEW-ART');
    expect(artCache.entries.has(`${ART_URL}?v=NEWBUILD&retry=1`)).toBe(false);
  });

  it('revalidates the voice manifest and falls back to the cached copy offline', async () => {
    const caches = new MemoryCacheStorage();
    const media = await caches.open('fable-media-v3');
    await media.put(`${MANIFEST_URL}?v=NEWBUILD`, new Response('OLD-MANIFEST'));

    let online = true;
    const sw = boot('NEWBUILD', caches, (url) => {
      if (!url.includes('/assets/voice/manifest.json')) return null;
      if (!online) throw new TypeError('offline');
      return new Response('NEW-MANIFEST');
    });

    const fresh = await sw.fetch(`${MANIFEST_URL}?v=NEWBUILD`);
    expect(await fresh.text()).toBe('NEW-MANIFEST');
    expect(sw.calls.at(-1)).toEqual({ url: `${MANIFEST_URL}?v=NEWBUILD`, cache: 'no-cache' });

    online = false;
    const cached = await sw.fetch(`${MANIFEST_URL}?v=NEWBUILD`);
    expect(await cached.text()).toBe('NEW-MANIFEST');
  });

  it('revalidates an unversioned asset while online and keeps the cached copy offline', async () => {
    const caches = new MemoryCacheStorage();
    const art = await caches.open('fable-art-v6-NEWBUILD');
    const texture = `${SCOPE}assets/ui/paper-grain.webp`;
    await art.put(texture, new Response('OLD-TEXTURE'));
    let online = true;
    const sw = boot('NEWBUILD', caches, (url) => {
      if (url !== texture) return null;
      if (!online) throw new TypeError('offline');
      return new Response('NEW-TEXTURE');
    });

    expect(await (await sw.fetch(texture)).text()).toBe('NEW-TEXTURE');
    expect(await (await art.match(texture))?.text()).toBe('NEW-TEXTURE');

    online = false;
    expect(await (await sw.fetch(texture)).text()).toBe('NEW-TEXTURE');
  });

  it('deletes only its own cache prefix on activate', async () => {
    const caches = new MemoryCacheStorage();
    await caches.open('fable-art-v2-OLDBUILD');
    await caches.open('fable-media-v2');
    await caches.open('unrelated-app');
    const sw = boot('NEWBUILD', caches, () => null);
    await sw.activate();
    expect((await caches.keys()).sort()).toEqual(['unrelated-app']);
  });
});
