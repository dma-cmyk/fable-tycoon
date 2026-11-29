// The boot gate registers the worker before the first asset request and must never delete the
// previous build's caches: while the old worker still controls the page, the versioned URLs carry
// its `retry` pass-through, and the new worker precaches its own shell before activating.

import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

const OLD_SW = 'https://fable.test/app/sw.js?v=OLDBUILD';
const NEW_HASH = 'abcd1234';

interface FakeServiceWorker {
  controller: { scriptURL: string } | null;
  register: Mock;
  addEventListener: Mock;
  removeEventListener: Mock;
  ready: Promise<unknown>;
}

function installBrowser(controllerUrl: string | null): FakeServiceWorker {
  const serviceWorker: FakeServiceWorker = {
    controller: controllerUrl ? { scriptURL: controllerUrl } : null,
    register: vi.fn(async () => ({})),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    ready: new Promise(() => undefined),
  };
  vi.stubGlobal('navigator', { webdriver: false, serviceWorker });
  vi.stubGlobal('location', { href: 'https://fable.test/app/' });
  vi.stubGlobal('document', {
    baseURI: 'https://fable.test/app/',
    querySelectorAll: () => [{ src: `https://fable.test/app/assets/index-${NEW_HASH}.js` }],
  });
  vi.stubEnv('DEV', false);
  vi.stubEnv('BASE_URL', './');
  return serviceWorker;
}

function installCaches(names: string[]): { keys: () => Promise<string[]>; delete: Mock } {
  const caches = {
    keys: async () => names,
    delete: vi.fn(async () => true),
  };
  vi.stubGlobal('caches', caches);
  return caches;
}

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('service worker boot gate', () => {
  it('registers this build without touching the previous build\'s caches', async () => {
    const caches = installCaches(['fable-shell-OLDBUILD', 'fable-art-v2-OLDBUILD', 'fable-media-v2']);
    const serviceWorker = installBrowser(OLD_SW);

    const { prepareServiceWorker } = await import('./serviceWorker');
    await prepareServiceWorker();

    // Deletion belongs to the new worker's activate, after its own shell is precached.
    expect(caches.delete).not.toHaveBeenCalled();
    expect(serviceWorker.register).toHaveBeenCalledWith(
      `https://fable.test/app/sw.js?v=${NEW_HASH}`,
      { scope: '/app/' },
    );
  });

  it('registers on a first visit and a same-build revisit alike', async () => {
    installCaches([]);
    const serviceWorker = installBrowser(`https://fable.test/app/sw.js?v=${NEW_HASH}`);

    const { prepareServiceWorker } = await import('./serviceWorker');
    await prepareServiceWorker();

    expect(serviceWorker.register).toHaveBeenCalledTimes(1);
  });
});