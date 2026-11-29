import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { emoteSfx, shopSfx, trainHornDue, warpSfx } from './fxSe';

describe('F18 warp SE', () => {
  it('maps every vehicle to its own existing recording', () => {
    expect(warpSfx('tornado')).toBe('tornado');
    expect(warpSfx('rocket')).toBe('rocket_launch');
    expect(warpSfx('plane')).toBe('plane_whoosh');
    expect(warpSfx('carpet')).toBe('portal');
    expect(warpSfx('realm')).toBe('portal');
    expect(warpSfx('event')).toBe('event');
  });

  it('keeps the generic event sound for a via it does not know', () => {
    expect(warpSfx(undefined)).toBe('event');
    expect(warpSfx('submarine' as never)).toBe('event');
  });

  it('gives the six vehicles five distinct sounds (carpet and realm share the portal)', () => {
    const tones = new Set(['tornado', 'rocket', 'plane', 'carpet', 'realm', 'event'].map((via) => warpSfx(via as never)));
    expect(tones.size).toBe(5);
  });
});

describe('F18 shop / emote', () => {
  it('opens the card shop with its own bell', () => {
    expect(shopSfx()).toBe('shop_bell');
  });

  it('adds the throw whoosh only to thrown emotes', () => {
    expect(emoteSfx('throw')).toBe('throw');
    expect(emoteSfx('jump')).toBeNull();
    expect(emoteSfx(undefined)).toBeNull();
  });
});

describe('F18 rail horn throttle', () => {
  it('honks only in 派手', () => {
    expect(trainHornDue(0, null, 'flashy')).toBe(true);
    expect(trainHornDue(0, null, 'standard')).toBe(false);
    expect(trainHornDue(0, null, 'calm')).toBe(false);
  });

  it('is at most one honk per three rounds', () => {
    expect(trainHornDue(3, 1, 'flashy')).toBe(false);
    expect(trainHornDue(3, 2, 'flashy')).toBe(false);
    expect(trainHornDue(4, 1, 'flashy')).toBe(true);
    expect(trainHornDue(6, 4, 'flashy')).toBe(false);
    expect(trainHornDue(7, 4, 'flashy')).toBe(true);
  });

  it('never honks on a non-finite round', () => {
    expect(trainHornDue(Number.NaN, null, 'flashy')).toBe(false);
  });
});

describe('F18 no new audio', () => {
  it('only names SE that already ship under public/assets/sfx', async () => {
    const dir = path.resolve(import.meta.dirname, '../../../public/assets/sfx');
    const files = new Set((await readdir(dir)).map((name) => name.replace(/\.mp3$/, '')));
    for (const name of [
      warpSfx('tornado'),
      warpSfx('rocket'),
      warpSfx('plane'),
      warpSfx('carpet'),
      shopSfx(),
      emoteSfx('throw'),
      'train_horn',
      'win',
      'lose',
      'goal_fanfare',
    ]) {
      expect(name && files.has(name), String(name)).toBe(true);
    }
  });
});