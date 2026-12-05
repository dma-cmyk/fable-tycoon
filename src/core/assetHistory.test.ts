import { describe, expect, it } from 'vitest';
import { GAME_DATA } from '../data/index';
import { actorOf, cpuDecide, createGame, sanitizeState, step } from './engine';
import type { GameConfig, GameState } from './types';

const CONFIG: GameConfig = {
  years: 3,
  seed: 424242,
  players: [
    { name: 'A', characterId: 'momotaro', isCpu: true, cpuLevel: 2 },
    { name: 'B', characterId: 'red_hood', isCpu: true, cpuLevel: 2 },
    { name: 'C', characterId: 'cinderella', isCpu: true, cpuLevel: 2 },
  ],
};

function advance(data: typeof GAME_DATA, state: GameState, predicate: (state: GameState) => boolean): GameState {
  let current = state;
  for (let steps = 0; steps < 8_000; steps += 1) {
    if (predicate(current)) return current;
    const actor = actorOf(current);
    if (actor === null) break;
    current = step(data, current, actor, cpuDecide(data, current)).state;
  }
  return current;
}

describe('cash history recording', () => {
  it('keeps one cash row per asset-history month with property value = total - cash', () => {
    let state = createGame(GAME_DATA, CONFIG).state;
    expect(state.cashHistory).toEqual([]);
    state = advance(GAME_DATA, state, (current) => current.assetHistory.length >= 4);
    expect(state.assetHistory.length).toBeGreaterThanOrEqual(4);
    expect(state.cashHistory).toHaveLength(state.assetHistory.length);
    state.assetHistory.forEach((totals, index) => {
      const cash = state.cashHistory?.[index];
      expect(cash).toHaveLength(state.players.length);
      cash?.forEach((value, playerIndex) => {
        expect(typeof value).toBe('number');
        const total = totals[playerIndex] ?? 0;
        expect(Number.isFinite(value)).toBe(true);
        // 物件（時価）は総資産から現金を引いた残り。価格は正なので負にはならない。
        expect(total - (value as number)).toBeGreaterThanOrEqual(-0.001);
        expect(value as number).toBeLessThanOrEqual(total + 0.001);
      });
    });
  });

  it('resumes an old save without cashHistory and records only the months after resuming', () => {
    let state = createGame(GAME_DATA, CONFIG).state;
    state = advance(GAME_DATA, state, (current) => current.assetHistory.length >= 3);
    const priorMonths = state.assetHistory.length;
    expect(priorMonths).toBeGreaterThanOrEqual(3);
    // 旧版のセーブにはこの項目が無い。
    delete (state as Partial<GameState>).cashHistory;
    state = advance(GAME_DATA, state, (current) => current.assetHistory.length > priorMonths);
    expect(state.assetHistory.length).toBe(priorMonths + 1);
    expect(state.cashHistory).toHaveLength(state.assetHistory.length);
    for (let index = 0; index < priorMonths; index += 1) {
      expect(state.cashHistory?.[index]).toEqual(state.players.map(() => null));
    }
    expect(state.cashHistory?.[priorMonths]?.every((value) => typeof value === 'number')).toBe(true);
  });

  it('carries cash history into the sanitized state that hosts send to online peers', () => {
    const state = createGame(GAME_DATA, CONFIG).state;
    state.round = 2;
    state.assetHistory = [
      [300, 260, 220],
      [320, 250, 230],
    ];
    state.cashHistory = [
      [120, 80, 40],
      [null, null, null],
    ];
    const publicState = sanitizeState(state);
    expect(publicState.cashHistory).toEqual([
      [120, 80, 40],
      [null, null, null],
    ]);
    expect(JSON.parse(JSON.stringify(publicState)).cashHistory).toEqual(publicState.cashHistory);
  });
});
