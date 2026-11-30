import { describe, expect, it } from 'vitest';
import { cardToneFor, cardUseSfx } from './fxCardCue';

describe('cardToneFor (F13)', () => {
  it('maps every kind to its own ink family', () => {
    expect(cardToneFor('move')).toBe('sea');
    expect(cardToneFor('money')).toBe('mustard');
    expect(cardToneFor('attack')).toBe('verm');
    expect(cardToneFor('defense')).toBe('slate');
    expect(cardToneFor('special')).toBe('plum');
  });

  it('never repeats a tone between two different kinds', () => {
    const tones = (['move', 'money', 'attack', 'defense', 'special'] as const).map(cardToneFor);
    expect(new Set(tones).size).toBe(5);
  });
});

describe('cardUseSfx (F13)', () => {
  it('lets each vehicle keep its own sound', () => {
    expect(cardUseSfx('express2', 'move')).toBe('train_horn');
    expect(cardUseSfx('express3', 'move')).toBe('train_horn');
    expect(cardUseSfx('pegasus', 'move')).toBe('plane_whoosh');
    expect(cardUseSfx('carpet', 'move')).toBe('portal');
    expect(cardUseSfx('rocket', 'move')).toBe('rocket_launch');
  });

  it('uses attack / money / seal sounds for the other kinds', () => {
    expect(cardUseSfx('tariff', 'attack')).toBe('throw');
    expect(cardUseSfx('takeover', 'attack')).toBe('throw');
    expect(cardUseSfx('subsidy', 'money')).toBe('coin_gain');
    expect(cardUseSfx('shield', 'defense')).toBe('stamp');
    expect(cardUseSfx('insider', 'special')).toBe('stamp');
  });

  it('uses the inspection stamp for the dwarf branch tour', () => {
    expect(cardUseSfx('dwarf_branch_tour', 'move')).toBe('stamp');
  });

  it('only picks SE that exist in the audio bank', () => {
    const known = new Set(['train_horn', 'plane_whoosh', 'portal', 'rocket_launch', 'throw', 'coin_gain', 'stamp']);
    for (const [id, kind] of [
      ['express2', 'move'],
      ['pegasus', 'move'],
      ['tariff', 'attack'],
      ['subsidy', 'money'],
      ['shield', 'defense'],
      ['insider', 'special'],
    ] as const) {
      expect(known.has(cardUseSfx(id, kind)), `${id}/${kind}`).toBe(true);
    }
  });
});
