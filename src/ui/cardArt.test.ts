// The card illustrations are addressed by convention (`assets/cards/<id>.webp`), so nothing in
// cards.json can drift from the files. This test is the hard gate: a card added without art
// fails here (and in tools/validate-data.mjs) instead of shipping an empty hand thumbnail.

import { existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import cards from '../data/cards.json';
import { cardArtPath } from './format';

const PUBLIC = fileURLToPath(new URL('../../public/', import.meta.url));
const MAX_BYTES = 60 * 1024;

describe('card art', () => {
  it('every card in cards.json has its conventional illustration', () => {
    const missing = cards.filter((card) => !existsSync(`${PUBLIC}${cardArtPath(card.id)}`));
    expect(missing.map((card) => card.id)).toEqual([]);
  });

  it('keeps each illustration under the 60 KB hand/shop budget', () => {
    const over = cards
      .map((card) => ({ id: card.id, bytes: statSync(`${PUBLIC}${cardArtPath(card.id)}`).size }))
      .filter((entry) => entry.bytes > MAX_BYTES);
    expect(over).toEqual([]);
  });

  it('uses ids not paths for the resolver', () => {
    expect(cardArtPath('express2')).toBe('assets/cards/express2.webp');
  });
});