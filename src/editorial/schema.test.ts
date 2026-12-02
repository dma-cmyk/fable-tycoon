import { describe, expect, it } from 'vitest';
import { EDITORIAL_STORES, missingStores } from './schema';
import { STORE_CITIES, STORE_CLIPPINGS, STORE_EDITIONS, STORE_JOURNEY_BADGES, STORE_SCENARIO_RESULTS } from './types';

describe('additive editorial DB migration', () => {
  it('creates only the two new stores for a version 1 database', () => {
    const missing = missingStores([STORE_EDITIONS, STORE_CLIPPINGS, STORE_CITIES]);
    expect(missing.map((spec) => spec.name)).toEqual([STORE_JOURNEY_BADGES, STORE_SCENARIO_RESULTS]);
  });

  it('keeps the composite key for a scenario result', () => {
    const scenario = missingStores([]).find((spec) => spec.name === STORE_SCENARIO_RESULTS);
    expect(scenario?.keyPath).toEqual(['scenarioId', 'revision']);
  });

  it('creates all five stores for a fresh database and none when already current', () => {
    expect(missingStores([]).map((spec) => spec.name)).toEqual(EDITORIAL_STORES.map((spec) => spec.name));
    expect(missingStores(EDITORIAL_STORES.map((spec) => spec.name))).toEqual([]);
  });

  it('is idempotent and never asks to delete a store', () => {
    const first = missingStores([STORE_EDITIONS, STORE_CLIPPINGS, STORE_CITIES]);
    const after = [STORE_EDITIONS, STORE_CLIPPINGS, STORE_CITIES, ...first.map((spec) => spec.name)];
    expect(missingStores(after)).toEqual([]);
  });
});