// The boot gate: on the first revisit after a deploy the previous worker may still control the
// page, so this deploy's caches must be gone before the new bundle may load art. The gate must
// resolve without waiting for `controllerchange` (a busy old tab can delay activation).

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

function installCaches(names: string[]): { keys: () => Promise<string[]>; delete: ReturnType<typeof vi.fn> } {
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
  it('flushes this app\'s previous caches before resolving on an update visit', async () => {
    const caches = installCaches([
      'fable-art-v2-OLDBUILD',
      'fable-media-v2',
      'fable-shell-OLDBUILD',
      'unrelated-app',
    ]);
    const serviceWorker = installBrowser(OLD_SW);

    const { prepareServiceWorker } = await import('./serviceWorker');
    await prepareServiceWorker();

    expect(caches.delete).toHaveBeenCalledWith('fable-art-v2-OLDBUILD');
    expect(caches.delete).toHaveBeenCalledWith('fable-media-v2');
    expect(caches.delete).not.toHaveBeenCalledWith('fable-shell-OLDBUILD');
    expect(caches.delete).not.toHaveBeenCalledWith('unrelated-app');
    expect(serviceWorker.register).toHaveBeenCalledWith(
      `https://fable.test/app/sw.js?v=${NEW_HASH}`,
      { scope: '/app/' },
    );
    // No controllerchange was dispatched: the gate resolved without waiting for activation.
    expect(serviceWorker.addEventListener).toHaveBeenCalledWith('controllerchange', expect.any(Function));
  });

  it('does not touch caches on a same-build revisit', async () => {
    const caches = installCaches(['fable-art-v6-NEWBUILD']);
    const serviceWorker = installBrowser(`https://fable.test/app/sw.js?v=${NEW_HASH}`);

    const { prepareServiceWorker } = await import('./serviceWorker');
    await prepareServiceWorker();

    expect(caches.delete).not.toHaveBeenCalled();
    expect(serviceWorker.register).toHaveBeenCalledTimes(1);
  });
});