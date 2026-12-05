import { describe, expect, it } from 'vitest';
import { createGame } from '../../core/engine';
import type { PublicState } from '../../core/engine';
import type { GameConfig } from '../../core/types';
import { GAME_DATA } from '../../data/index';
import {
  assetBreakdownBands,
  assetXAt,
  assetYAt,
  buildAssetChartPoints,
  computeAssetScale,
  hasAssetBreakdown,
} from './assetChart';

const CONFIG: GameConfig = {
  years: 1,
  seed: 7,
  players: [
    { name: 'A', characterId: 'momotaro', isCpu: true, cpuLevel: 1 },
    { name: 'B', characterId: 'red_hood', isCpu: true, cpuLevel: 1 },
  ],
};

function chartState(): PublicState {
  const state = createGame(GAME_DATA, CONFIG).state;
  state.round = 3;
  state.assetHistory = [
    [300, 420],
    [520, 460],
    [380, 500],
  ];
  state.cashHistory = [
    [120, 200],
    [null, null],
    [-180, 210],
  ];
  return state;
}

describe('asset breakdown bands', () => {
  it('stacks cash above property when cash is positive', () => {
    expect(assetBreakdownBands(300, 120)).toEqual([
      { kind: 'property', from: 0, to: 180 },
      { kind: 'cash', from: 180, to: 300 },
    ]);
  });

  it('puts a negative cash balance below zero and keeps property above it', () => {
    const bands = assetBreakdownBands(380, -180);
    expect(bands).toEqual([
      { kind: 'property', from: 0, to: 560 },
      { kind: 'debt', from: -180, to: 0 },
    ]);
    // 物件（時価）と借金の合計が総資産になる。
    const property = bands.find((band) => band.kind === 'property');
    const debt = bands.find((band) => band.kind === 'debt');
    expect((property?.to ?? 0) + (debt?.from ?? 0)).toBeCloseTo(380);
  });
});

describe('asset chart coordinates', () => {
  it('includes negative cash in the y range and maps min/max to the plot edges', () => {
    const scale = computeAssetScale([300, 500, -180], 5);
    expect(scale.min).toBeLessThanOrEqual(-180);
    expect(scale.max).toBeGreaterThanOrEqual(500);
    expect(assetYAt(scale.min, scale, 20, 120)).toBeCloseTo(140);
    expect(assetYAt(scale.max, scale, 20, 120)).toBeCloseTo(20);
    expect(assetYAt(0, scale, 20, 120)).toBeGreaterThan(20);
    expect(assetYAt(0, scale, 20, 120)).toBeLessThan(140);
  });

  it('spreads points across the plot and centers a single point', () => {
    expect(assetXAt(0, 3, 40, 300)).toBeCloseTo(40);
    expect(assetXAt(1, 3, 40, 300)).toBeCloseTo(190);
    expect(assetXAt(2, 3, 40, 300)).toBeCloseTo(340);
    expect(assetXAt(0, 1, 40, 300)).toBeCloseTo(190);
  });
});

describe('asset chart points', () => {
  it('carries aligned cash rows and leaves unrecorded months as null', () => {
    const state = chartState();
    const points = buildAssetChartPoints(state);
    expect(points.map((point) => point.cash)).toEqual([
      [120, 200],
      [null, null],
      [-180, 210],
    ]);
    expect(hasAssetBreakdown(state)).toBe(true);
  });

  it('reads an old save without cashHistory as totals only', () => {
    const state = chartState();
    delete state.cashHistory;
    const points = buildAssetChartPoints(state);
    expect(points.every((point) => point.cash === undefined)).toBe(true);
    expect(hasAssetBreakdown(state)).toBe(false);
  });
});
