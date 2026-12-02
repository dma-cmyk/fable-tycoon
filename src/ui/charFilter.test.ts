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

describe('character filter', () => {
  it('maps 日本 to japan and counts 13', () => {
    expect(chars.filter((character) => regionGroupOf(character.originRegion) === 'japan')).toHaveLength(13);
    expect(filterCharacters(chars, { ...ALL, region: 'japan' })).toHaveLength(13);
  });

  it('filters 日本 + animal to 4', () => {
    expect(filterCharacters(chars, { ...ALL, region: 'japan', role: 'animal' })).toHaveLength(4);
  });

  it('maps every character to exactly one of the 4 region groups', () => {
    expect(chars).toHaveLength(68);
    for (const character of chars) {
      const matches = (['japan', 'europe', 'asia_middle_east', 'africa_latam'] as const).filter(
        (group) => regionGroupOf(character.originRegion) === group,
      );
      expect(matches).toHaveLength(1);
    }
    expect(filterCharacters(chars, { ...ALL, region: 'japan' })).toHaveLength(13);
    expect(filterCharacters(chars, { ...ALL, region: 'europe' })).toHaveLength(38);
    expect(filterCharacters(chars, { ...ALL, region: 'asia_middle_east' })).toHaveLength(11);
    expect(filterCharacters(chars, { ...ALL, region: 'africa_latam' })).toHaveLength(6);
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
