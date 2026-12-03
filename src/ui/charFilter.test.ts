import { describe, expect, it } from 'vitest';
import { GAME_DATA } from '../data/index';
import type { CharacterFilterState } from './charFilter';
import { filterCharacters, hasActiveFilters, perkGroupOf, regionGroupOf } from './charFilter';

const ALL: CharacterFilterState = {
  query: '',
  region: 'all',
  role: 'all',
  perkGroup: 'all',
  availableOnly: false,
};

const chars = GAME_DATA.characters;
const regionCounts = {
  japan: chars.filter((character) => regionGroupOf(character.originRegion) === 'japan').length,
  europe: chars.filter((character) => regionGroupOf(character.originRegion) === 'europe').length,
  asia_middle_east: chars.filter((character) => regionGroupOf(character.originRegion) === 'asia_middle_east').length,
  africa_latam: chars.filter((character) => regionGroupOf(character.originRegion) === 'africa_latam').length,
};

describe('character filter', () => {
  it('maps every Japanese character to japan', () => {
    expect(regionCounts.japan).toBeGreaterThanOrEqual(13);
    expect(filterCharacters(chars, { ...ALL, region: 'japan' })).toHaveLength(regionCounts.japan);
    expect(chars.some((character) => character.id === 'kintaro_bear')).toBe(true);
  });

  it('filters 日本 + animal to every Japanese animal', () => {
    const japanAnimals = chars.filter(
      (character) => regionGroupOf(character.originRegion) === 'japan' && character.role === 'animal',
    ).length;
    expect(japanAnimals).toBeGreaterThanOrEqual(4);
    expect(filterCharacters(chars, { ...ALL, region: 'japan', role: 'animal' })).toHaveLength(japanAnimals);
  });

  it('maps every character to exactly one of the 4 region groups', () => {
    expect(chars.length).toBeGreaterThan(0);
    for (const character of chars) {
      const matches = (['japan', 'europe', 'asia_middle_east', 'africa_latam'] as const).filter(
        (group) => regionGroupOf(character.originRegion) === group,
      );
      expect(matches).toHaveLength(1);
    }
    expect(regionCounts.japan + regionCounts.europe + regionCounts.asia_middle_east + regionCounts.africa_latam)
      .toBe(chars.length);
    expect(filterCharacters(chars, { ...ALL, region: 'japan' })).toHaveLength(regionCounts.japan);
    expect(filterCharacters(chars, { ...ALL, region: 'europe' })).toHaveLength(regionCounts.europe);
    expect(filterCharacters(chars, { ...ALL, region: 'asia_middle_east' })).toHaveLength(regionCounts.asia_middle_east);
    expect(filterCharacters(chars, { ...ALL, region: 'africa_latam' })).toHaveLength(regionCounts.africa_latam);
  });

  it('classifies new regions into the expected 4 groups', () => {
    expect(regionGroupOf('北欧')).toBe('europe');
    expect(regionGroupOf('アイルランド')).toBe('europe');
    expect(regionGroupOf('インド')).toBe('asia_middle_east');
    expect(regionGroupOf('東南アジア')).toBe('asia_middle_east');
    expect(regionGroupOf('ブラジル')).toBe('africa_latam');
    expect(regionGroupOf('ペルー')).toBe('africa_latam');
    expect(regionGroupOf('東アフリカ')).toBe('africa_latam');
  });

  it('maps every non-none perk to a group', () => {
    for (const character of chars) {
      if (character.perk === 'none') continue;
      expect(perkGroupOf(character.perk)).not.toBeNull();
    }
  });

  it('availableOnly drops taken characters', () => {
    const taken = new Set([chars[0].id]);
    expect(filterCharacters(chars, { ...ALL, availableOnly: true }, taken)).toHaveLength(chars.length - 1);
    expect(filterCharacters(chars, { ...ALL, availableOnly: true }).find((c) => c.id === chars[0].id)).toBeDefined();
  });

  it('reports active filters', () => {
    expect(hasActiveFilters(ALL)).toBe(false);
    expect(hasActiveFilters({ ...ALL, query: '桃' })).toBe(true);
    expect(hasActiveFilters({ ...ALL, availableOnly: true })).toBe(true);
  });
});
