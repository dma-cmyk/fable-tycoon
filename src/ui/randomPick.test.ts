import { describe, expect, it } from 'vitest';
import { assignDistinctChangedIds } from './randomPick';

const POOL = Array.from({ length: 60 }, (_, index) => `c${index}`);

describe('assignDistinctChangedIds', () => {
  it('changes every seat and never duplicates over 200 re-rolls', () => {
    let previous = ['c0', 'c1', 'c2', 'c3'];
    for (let round = 0; round < 200; round += 1) {
      const picked = assignDistinctChangedIds(POOL, previous);
      expect(picked).toHaveLength(previous.length);
      expect(new Set(picked).size).toBe(picked.length);
      picked.forEach((id, slot) => expect(id).not.toBe(previous[slot]));
      previous = picked;
    }
  });

  it('returns distinct ids even when a previous id cannot be avoided', () => {
    const picked = assignDistinctChangedIds(['a', 'b'], ['a', 'a']);
    expect(picked).toHaveLength(2);
    expect(new Set(picked).size).toBe(2);
  });

  it('returns only what the pool can fill', () => {
    expect(assignDistinctChangedIds(['a'], ['a', 'b'])).toEqual(['a']);
  });
});
