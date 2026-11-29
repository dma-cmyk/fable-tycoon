// Long-game safety harness (2026-11-29). Opt-in because a 99-year CPU game takes ~30 s:
//
//   FABLE_SIM=1 npx vitest run src/core/long-game.test.ts --silent=false
//
// It answers the questions the 30/50/99/無制限 addition raises:
//  - does an unlimited game really never end by itself, and can a human end it?
//  - do money, prices and event scales stay finite and well inside the safe-integer range?
//  - how big does the serialized state get, and how long does one year take?
//
// Numbers are printed for the implementation report.

import { describe, expect, it } from 'vitest';
import type { GameConfig, GameState } from './types';
import { GAME_DATA } from '../data/index';
import {
  actorOf,
  ASSET_HISTORY_CAP,
  createGame,
  cpuDecide,
  netWorth,
  sanitizeState,
  step,
} from './engine';
import { isFinalYearActive, plannedFinalYear } from './years';
import { RECENT_EVENT_HISTORY_CAP } from './events';
import { currentPrice } from './economy';

const run = process.env.FABLE_SIM === '1' ? describe : describe.skip;
const CHARACTERS = ['momotaro', 'sinbad', 'alice', 'red_hood'];
const STATE_SIZE_LIMIT = 100_000;
const MONEY_LIMIT = 1e13;

interface RunStats {
  yearsPlayed: number;
  steps: number;
  stateBytes: number;
  maxAbsCash: number;
  maxAbsNet: number;
  maxAbsPrice: number;
  perYearMs: number[];
  assetHistory: number;
  recentEvents: number;
}

function config(years: number, seed: number, humanSeat = false): GameConfig {
  return {
    years,
    seed,
    players: CHARACTERS.map((characterId, i) => ({
      name: `P${i}`,
      characterId,
      isCpu: i !== 0 || !humanSeat,
      cpuLevel: (i === 0 ? 3 : i === 1 ? 2 : i === 2 ? 3 : 2) as 1 | 2 | 3,
    })),
  };
}

function maxPrice(state: GameState): number {
  let max = 0;
  for (const city of GAME_DATA.cities) {
    for (const property of city.properties) {
      const price = currentPrice(GAME_DATA, state, property.id);
      if (!Number.isFinite(price)) throw new Error(`non-finite price ${property.id}: ${price}`);
      max = Math.max(max, Math.abs(price));
    }
  }
  return max;
}

function checkFinite(state: GameState): void {
  for (const player of state.players) {
    if (!Number.isFinite(player.cash)) throw new Error(`non-finite cash for ${player.name}`);
    const worth = netWorth(GAME_DATA, state, player.id);
    if (!Number.isFinite(worth)) throw new Error(`non-finite net worth for ${player.name}`);
    if (!Number.isSafeInteger(Math.round(player.cash))) throw new Error(`cash outside safe integers: ${player.cash}`);
    if (!Number.isSafeInteger(Math.round(worth))) throw new Error(`net worth outside safe integers: ${worth}`);
  }
  for (const mod of state.priceMod ? Object.values(state.priceMod) : []) {
    if (mod === undefined || !Number.isFinite(mod)) throw new Error(`non-finite priceMod: ${String(mod)}`);
  }
}

/** Plays until `stopYear` or game over. `humanSeat` lets the caller end an unlimited game. */
function play(
  years: number,
  seed: number,
  stopYear: number,
  options: { humanSeat?: boolean; endAtStop?: 'final_year' | 'now' } = {},
): RunStats {
  const created = createGame(GAME_DATA, config(years, seed, options.humanSeat));
  let state = created.state;
  let steps = 0;
  let yearStarted = performance.now();
  let currentYear = state.year;
  const perYearMs: number[] = [];
  let maxAbsCash = 0;
  let maxAbsNet = 0;
  let maxAbsPrice = 0;

  const sample = () => {
    checkFinite(state);
    for (const player of state.players) {
      maxAbsCash = Math.max(maxAbsCash, Math.abs(player.cash));
      maxAbsNet = Math.max(maxAbsNet, Math.abs(netWorth(GAME_DATA, state, player.id)));
    }
    maxAbsPrice = Math.max(maxAbsPrice, maxPrice(state));
  };

  sample();
  while (state.phase.t !== 'game_over' && state.year <= stopYear) {
    if (state.year !== currentYear) {
      const now = performance.now();
      perYearMs.push(now - yearStarted);
      yearStarted = now;
      currentYear = state.year;
    }
    const actor = actorOf(state);
    if (actor === null) throw new Error(`no actor in phase ${state.phase.t}`);
    const result = step(GAME_DATA, state, actor, cpuDecide(GAME_DATA, state));
    state = result.state;
    steps += 1;
    if (steps % 400 === 0) sample();
    if (steps > 2_000_000) throw new Error('simulation did not terminate');
  }
  sample();

  if (state.phase.t !== 'game_over' && options.endAtStop !== undefined && options.humanSeat) {
    const ended = step(GAME_DATA, state, 0, { t: 'end_game', mode: options.endAtStop });
    state = ended.state;
    // A declared final year must actually finish in the remaining months of that year.
    let guard = 0;
    while (state.phase.t !== 'game_over' && guard < 20_000) {
      const actor = actorOf(state);
      if (actor === null) throw new Error(`no actor after end_game in ${state.phase.t}`);
      const result = step(GAME_DATA, state, actor, cpuDecide(GAME_DATA, state));
      state = result.state;
      guard += 1;
    }
    if (state.phase.t !== 'game_over') throw new Error('game did not end after the declared final year');
  }

  const serialized = JSON.stringify(sanitizeState(state));
  perYearMs.push(performance.now() - yearStarted);
  return {
    yearsPlayed: state.year,
    steps,
    stateBytes: serialized.length,
    maxAbsCash,
    maxAbsNet,
    maxAbsPrice,
    perYearMs,
    assetHistory: state.assetHistory.length,
    recentEvents: state.recentEvents?.length ?? 0,
  };
}

function report(label: string, stats: RunStats): void {
  const sorted = [...stats.perYearMs].sort((a, b) => a - b);
  const median = sorted.length > 0 ? sorted[sorted.length >> 1] : 0;
  const avg = sorted.length > 0 ? sorted.reduce((a, b) => a + b, 0) / sorted.length : 0;
  const max = sorted.length > 0 ? sorted[sorted.length - 1] : 0;
  console.log(
    [
      `--- ${label} ---`,
      `years played: ${stats.yearsPlayed}, steps: ${stats.steps}`,
      `state json: ${stats.stateBytes} bytes, assetHistory: ${stats.assetHistory}, recentEvents: ${stats.recentEvents}`,
      `max |cash|: ${(stats.maxAbsCash / 10000).toFixed(2)} 兆円, max |net worth|: ${(stats.maxAbsNet / 10000).toFixed(2)} 兆円`,
      `max |property price|: ${stats.maxAbsPrice.toFixed(0)} 億円`,
      `engine ms per year: median ${median.toFixed(0)} / avg ${avg.toFixed(0)} / max ${max.toFixed(0)}`,
    ].join('\n'),
  );
}

run('long games (FABLE_SIM=1)', () => {
  it(
    'plays 30 years without unsafe money and with a bounded state',
    () => {
      const stats = play(30, 11, 30);
      report('30-year CPU game', stats);
      expect(stats.yearsPlayed).toBe(30);
      expect(stats.stateBytes).toBeLessThan(STATE_SIZE_LIMIT);
      expect(stats.maxAbsCash).toBeLessThan(MONEY_LIMIT);
      expect(stats.maxAbsNet).toBeLessThan(MONEY_LIMIT);
      expect(stats.assetHistory).toBeLessThanOrEqual(ASSET_HISTORY_CAP);
      expect(stats.recentEvents).toBeLessThanOrEqual(RECENT_EVENT_HISTORY_CAP);
    },
    600_000,
  );

  it(
    'plays 99 years without unsafe money and with a bounded state',
    () => {
      const stats = play(99, 12, 99);
      report('99-year CPU game', stats);
      expect(stats.yearsPlayed).toBe(99);
      expect(stats.stateBytes).toBeLessThan(STATE_SIZE_LIMIT);
      expect(stats.maxAbsCash).toBeLessThan(MONEY_LIMIT);
      expect(stats.maxAbsNet).toBeLessThan(MONEY_LIMIT);
      expect(stats.assetHistory).toBeLessThanOrEqual(ASSET_HISTORY_CAP);
      expect(stats.recentEvents).toBeLessThanOrEqual(RECENT_EVENT_HISTORY_CAP);
    },
    900_000,
  );

  it(
    'never ends an unlimited game by itself and finishes after the human ends it at year 120',
    () => {
      const created = createGame(GAME_DATA, config(0, 13, true));
      let state = created.state;
      let steps = 0;
      while (state.year < 120) {
        if (state.phase.t === 'game_over') break;
        const actor = actorOf(state);
        if (actor === null) throw new Error(`no actor in phase ${state.phase.t}`);
        state = step(GAME_DATA, state, actor, cpuDecide(GAME_DATA, state)).state;
        steps += 1;
        if (steps > 2_000_000) throw new Error('unlimited game did not reach year 120');
      }
      expect(state.phase.t).not.toBe('game_over');
      expect(plannedFinalYear(state)).toBeNull();
      expect(isFinalYearActive(state)).toBe(false);

      const ended = step(GAME_DATA, state, 0, { t: 'end_game', mode: 'final_year' });
      state = ended.state;
      expect(state.finalYear).not.toBeUndefined();
      let guard = 0;
      while (state.phase.t !== 'game_over' && guard < 20_000) {
        const actor = actorOf(state);
        if (actor === null) throw new Error(`no actor after end_game in ${state.phase.t}`);
        state = step(GAME_DATA, state, actor, cpuDecide(GAME_DATA, state)).state;
        guard += 1;
      }
      expect(state.phase.t).toBe('game_over');
      checkFinite(state);
      const bytes = JSON.stringify(sanitizeState(state)).length;
      console.log(
        `--- unlimited stopped at year ${state.year} ---\nsteps until year 120: ${steps}, steps after end: ${guard}, final state json: ${bytes} bytes, finalYear: ${String(state.finalYear)}`,
      );
      expect(bytes).toBeLessThan(STATE_SIZE_LIMIT);
    },
    900_000,
  );
});