// Asset URLs must carry the deploy id, and a page controlled by an older worker must be
// recognised as an update before art loading starts (see src/ui/serviceWorker.ts).

import { afterEach, describe, expect, it, vi } from 'vitest';
import { deployAssetUrl, deployVersion, withDeployVersion } from './assetVersion';
import { isUpdateTakeoverNeeded } from './serviceWorker';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('deploy versioned asset urls', () => {
  it('pins art and manifest URLs to the hashed entry bundle', () => {
    vi.stubGlobal('document', {
      baseURI: 'https://fable.test/app/',
      querySelectorAll: () => [{ src: 'https://fable.test/app/assets/index-adfIdWLR.js' }],
    });

    expect(deployVersion()).toBe('adfIdWLR');
    expect(deployAssetUrl('assets/voice/manifest.json')).toBe(
      'https://fable.test/app/assets/voice/manifest.json?v=adfIdWLR',
    );
    // Already versioned / non-http sources are handled without a second `?`.
    const dataUrl = 'data:image/png;base64,AAAA';
    expect(withDeployVersion(dataUrl)).toBe(dataUrl);
  });
});

describe('service worker takeover detection', () => {
  it('waits only when a controller from an older deploy is in charge', () => {
    expect(isUpdateTakeoverNeeded(null, 'NEWBUILD')).toBe(false);
    expect(isUpdateTakeoverNeeded('https://fable.test/app/sw.js?v=OLDBUILD', 'NEWBUILD')).toBe(true);
    expect(isUpdateTakeoverNeeded('https://fable.test/app/sw.js?v=NEWBUILD', 'NEWBUILD')).toBe(false);
    // A worker registered without the version parameter is also an older generation.
    expect(isUpdateTakeoverNeeded('https://fable.test/app/sw.js', 'NEWBUILD')).toBe(true);
  });
});
