import { describe, expect, it } from 'vitest';
import { JOY_SPRITE_IDS, SAD_SPRITE_IDS } from '../assetManifest';
import { lineSpriteFor, moodSpriteFor, speakerMoodForLineKey } from './fxCharacter';

describe('speakerMoodForLineKey (F14)', () => {
  it('turns the happy line keys into joy', () => {
    for (const key of ['blue', 'buy', 'monopoly', 'goal', 'card']) {
      expect(speakerMoodForLineKey(key), key).toBe('joy');
    }
  });

  it('turns the painful line keys into sad', () => {
    for (const key of ['red', 'piper_hit', 'piper_get', 'lose']) {
      expect(speakerMoodForLineKey(key), key).toBe('sad');
    }
  });

  it('leaves every other key (and the gaps) neutral', () => {
    for (const key of ['turn', 'win', 'destination', 'news', '', undefined, null]) {
      expect(speakerMoodForLineKey(key), String(key)).toBeNull();
    }
  });
});

describe('moodSpriteFor (F14)', () => {
  it('points at the joy / sad variant of a character that has one', () => {
    // Art URLs carry the build's `?v=` cache key (src/ui/assetVersion.ts).
    expect(moodSpriteFor('aka_oni', 'joy')).toMatch(/chars\/aka_oni_joy\.webp(\?v=[^&]+)?$/);
    expect(moodSpriteFor('aka_oni', 'sad')).toMatch(/chars\/aka_oni_sad\.webp(\?v=[^&]+)?$/);
  });

  it('ships both variants for every character (the window never asks for a missing file)', () => {
    expect(JOY_SPRITE_IDS.size).toBeGreaterThanOrEqual(60);
    for (const id of JOY_SPRITE_IDS) expect(SAD_SPRITE_IDS.has(id), id).toBe(true);
    for (const id of JOY_SPRITE_IDS) {
      expect(moodSpriteFor(id, 'joy'), id).not.toBeNull();
      expect(moodSpriteFor(id, 'sad'), id).not.toBeNull();
    }
  });

  it('returns null for an unknown character, an NPC or no mood', () => {
    expect(moodSpriteFor('nobody', 'joy')).toBeNull();
    expect(moodSpriteFor(null, 'joy')).toBeNull();
    expect(moodSpriteFor('aka_oni', null)).toBeNull();
  });
});

describe('lineSpriteFor (F14)', () => {
  const neutral = '/assets/chars/aka_oni.webp';

  it('prefers the mood variant', () => {
    expect(lineSpriteFor('aka_oni', 'joy', neutral)).toMatch(/_joy\.webp(\?v=[^&]+)?$/);
  });

  it('keeps the neutral sprite when there is no mood or no variant', () => {
    expect(lineSpriteFor('aka_oni', null, neutral)).toBe(neutral);
    expect(lineSpriteFor('nobody', 'sad', neutral)).toBe(neutral);
    expect(lineSpriteFor(null, 'sad', neutral)).toBe(neutral);
    expect(lineSpriteFor(null, null, undefined)).toBeUndefined();
  });
});
