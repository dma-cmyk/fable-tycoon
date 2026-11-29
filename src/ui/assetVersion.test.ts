// Asset URLs carry the deploy id, and while a previous worker still controls the page they also
// carry that worker's `retry` pass-through (it matches cached paths with ignoreSearch, so `?v=`
// alone cannot escape it).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isUpdateTakeoverNeeded } from './serviceWorker';

const ENTRY = 'https://fable.test/app/assets/index-abcd1234.js';

function stubBrowser(controller: string | null): void {
  vi.stubGlobal('document', {
    baseURI: 'https://fable.test/app/',
    querySelectorAll: () => [{ src: ENTRY }],
  });
  vi.stubGlobal('navigator', {
    webdriver: false,
    serviceWorker: { controller: controller ? { scriptURL: controller } : null },
  });
}

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('deploy versioned asset urls', () => {
  it('pins art and manifest URLs to the hashed entry bundle', async () => {
    stubBrowser(null);
    const { deployAssetUrl, deployVersion, withDeployVersion } = await import('./assetVersion');

    expect(deployVersion()).toBe('abcd1234');
    expect(deployAssetUrl('assets/voice/manifest.json')).toBe(
      'https://fable.test/app/assets/voice/manifest.json?v=abcd1234',
    );
    const dataUrl = 'data:image/png;base64,AAAA';
    expect(withDeployVersion(dataUrl)).toBe(dataUrl);
  });

  it('adds the previous worker\'s retry pass-through until the new one claims', async () => {
    stubBrowser('https://fable.test/app/sw.js?v=OLDBUILD');
    const { deployAssetUrl } = await import('./assetVersion');
    expect(deployAssetUrl('assets/voice/manifest.json')).toBe(
      'https://fable.test/app/assets/voice/manifest.json?v=abcd1234&retry=abcd1234',
    );
    expect(deployAssetUrl('assets/chars/momotaro.webp')).toContain('retry=abcd1234');
  });

  it('drops the pass-through once this build\'s worker controls the page', async () => {
    stubBrowser('https://fable.test/app/sw.js?v=abcd1234');
    const { deployAssetUrl } = await import('./assetVersion');
    expect(deployAssetUrl('assets/chars/momotaro.webp')).toBe(
      'https://fable.test/app/assets/chars/momotaro.webp?v=abcd1234',
    );
  });
});

describe('service worker takeover detection', () => {
  it('waits only when a controller from an older deploy is in charge', () => {
    expect(isUpdateTakeoverNeeded(null, 'NEWBUILD')).toBe(false);
    expect(isUpdateTakeoverNeeded('https://fable.test/app/sw.js?v=OLDBUILD', 'NEWBUILD')).toBe(true);
    expect(isUpdateTakeoverNeeded('https://fable.test/app/sw.js?v=NEWBUILD', 'NEWBUILD')).toBe(false);
    expect(isUpdateTakeoverNeeded('https://fable.test/app/sw.js', 'NEWBUILD')).toBe(true);
  });
});