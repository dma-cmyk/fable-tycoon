import { afterEach, describe, expect, it } from 'vitest';
import { readUiSettings, saveUiSettings } from './settings';

const KEY = 'fable.ui.settings';

function installStorage(initial: Record<string, string> = {}): Map<string, string> {
  const data = new Map(Object.entries(initial));
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => {
        data.set(key, String(value));
      },
      removeItem: (key: string) => {
        data.delete(key);
      },
    },
  });
  return data;
}

describe('saved UI settings', () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  afterEach(() => {
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });

  it('reads an existing save that selected 一歩ずつ, keeping every other field', () => {
    installStorage({
      [KEY]: JSON.stringify({
        fxSpeed: 2,
        autoAdvance: false,
        showChat: false,
        reducedMotion: true,
        pacing: 'step',
        fxIntensity: 'calm',
        fullscreen: true,
      }),
    });
    expect(readUiSettings()).toEqual({
      fxSpeed: 2,
      autoAdvance: false,
      showChat: false,
      reducedMotion: true,
      pacing: 'step',
      fxIntensity: 'calm',
      fullscreen: true,
    });
  });

  it('falls back to 標準 for an unknown tempo and saves 一歩ずつ for the next visit', () => {
    const data = installStorage({ [KEY]: JSON.stringify({ pacing: 'unknown-tempo' }) });
    expect(readUiSettings().pacing).toBe('standard');
    saveUiSettings({ pacing: 'step' });
    const written: unknown = JSON.parse(data.get(KEY) ?? '{}');
    expect(written).toMatchObject({ pacing: 'step' });
    expect(readUiSettings().pacing).toBe('step');
  });

  it('reads a save written before the tempo setting existed as 標準', () => {
    installStorage({ [KEY]: JSON.stringify({ fxSpeed: 1, autoAdvance: true, showChat: true, reducedMotion: false }) });
    expect(readUiSettings().pacing).toBe('standard');
  });
});