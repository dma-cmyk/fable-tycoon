// Long-game contract tests (2026-11-29): 30/50/99-year games and 無制限.
//
// Everything runs on the hand-written board fixture (src/core/test-fixture.ts), so a full
// multi-year game is fast and independent of generated JSON.

import { describe, expect, it } from 'vitest';
import type { Action, GameConfig, GameEventDef, GameState } from './types';
import { fixtureData } from './test-fixture';
import { ALLOWED_YEARS, EngineError, createGame, step } from './engine';
import {
  characterPerk,
  INCOME_MOD_MAX,
  incomeMultiplier,
  industryPriceMult,
  perkIndustryMultiplier,
  PRICE_MOD_MAX,
  YEAR_SCALE_MAX,
  yearScale,
} from './economy';
import { applyEffects, markEventUsed, RECENT_EVENT_HISTORY_CAP } from './events';
import {
  endGameFinalYear,
  isFinalStretch,
  isFinalYearActive,
  isFinalYearOpening,
  isUnlimitedYears,
  plannedFinalYear,
  settlementsRemaining,
  UNLIMITED_PLANNING_YEARS,
  yearsLabel,
} from './years';
import { isFinalYearActive as activeFromShowdown } from './showdown';

const data = fixtureData;

function config(years: number, seed = 7): GameConfig {
  const characters = ['momotaro', 'sinbad', 'alice', 'red_hood'];
  return {
    years,
    seed,
    players: [false, true, true, true].map((isCpu, i) => ({
      name: `P${i}`,
      characterId: characters[i],
      isCpu,
      ...(isCpu ? { cpuLevel: 2 as const } : {}),
    })),
  };
}

function fresh(years = 0, seed = 7): GameState {
  return createGame(data, config(years, seed)).state;
}

describe('year options', () => {
  it('offers 30/50/99 and 無制限 after the existing lengths', () => {
    expect(ALLOWED_YEARS).toEqual([1, 3, 5, 10, 20, 30, 50, 99, 0]);
    for (const years of ALLOWED_YEARS) {
      const state = fresh(years);
      expect(state.config.years).toBe(years);
    }
    for (const years of [0, 2, 21, 100, -1, 1.5]) {
      if ((ALLOWED_YEARS as readonly number[]).includes(years)) continue;
      expect(() => createGame(data, config(years))).toThrowError(EngineError);
    }
  });

  it('labels 0 as 無制限 everywhere', () => {
    expect(yearsLabel(0)).toBe('無制限');
    expect(yearsLabel(99)).toBe('99年');
    expect(yearsLabel(1)).toBe('1年');
  });
});

describe('final-year predicates', () => {
  it('keeps the existing fixed-year and 1-year rules', () => {
    expect(isFinalYearActive({ year: 2, month: 4, config: { years: 3 } })).toBe(false);
    expect(isFinalYearActive({ year: 3, month: 4, config: { years: 3 } })).toBe(true);
    expect(isFinalYearActive({ year: 1, month: 12, config: { years: 1 } })).toBe(false);
    expect(isFinalYearActive({ year: 1, month: 1, config: { years: 1 } })).toBe(true);
    expect(isFinalYearOpening({ year: 3, month: 4, config: { years: 3 } })).toBe(true);
    expect(isFinalYearOpening({ year: 3, month: 5, config: { years: 3 } })).toBe(false);
    expect(isFinalStretch({ year: 1, month: 4, config: { years: 1 } })).toBe(true);
    expect(isFinalStretch({ year: 1, month: 4, config: { years: 3 } })).toBe(false);
    expect(isFinalStretch({ year: 1, month: 4, config: { years: 0 } })).toBe(false);
  });

  it('never activates the final year by itself in an unlimited game', () => {
    for (const year of [1, 30, 120, 200]) {
      expect(plannedFinalYear({ year, month: 4, config: { years: 0 } })).toBeNull();
      expect(isFinalYearActive({ year, month: 4, config: { years: 0 } })).toBe(false);
      expect(isFinalYearOpening({ year, month: 4, config: { years: 0 } })).toBe(false);
    }
  });

  it('activates the declared final year and opens the banner at its April', () => {
    const state = { year: 5, month: 7, config: { years: 0 }, finalYear: 5 };
    expect(plannedFinalYear(state)).toBe(5);
    expect(isFinalYearActive(state)).toBe(true);
    expect(isFinalYearOpening(state)).toBe(false);
    expect(isFinalYearOpening({ ...state, month: 4 })).toBe(true);
    expect(isFinalYearActive({ ...state, year: 4 })).toBe(false);
  });

  it('shares the same predicates through showdown for existing callers', () => {
    const view = { year: 3, month: 4, config: { years: 3 } };
    expect(activeFromShowdown(view)).toBe(isFinalYearActive(view));
  });

  it('picks this year as final, or next year in the last month', () => {
    expect(endGameFinalYear({ year: 7, month: 4 })).toBe(7);
    expect(endGameFinalYear({ year: 7, month: 12 })).toBe(7);
    expect(endGameFinalYear({ year: 7, month: 2 })).toBe(7);
    expect(endGameFinalYear({ year: 7, month: 3 })).toBe(8);
  });

  it('gives unlimited games a fixed CPU planning horizon', () => {
    expect(settlementsRemaining({ year: 4, month: 8, config: { years: 0 } })).toBe(UNLIMITED_PLANNING_YEARS);
    expect(settlementsRemaining({ year: 4, month: 8, config: { years: 0 }, finalYear: 9 })).toBe(6);
    expect(settlementsRemaining({ year: 4, month: 8, config: { years: 10 } })).toBe(7);
    expect(settlementsRemaining({ year: 10, month: 8, config: { years: 10 } })).toBe(1);
  });

  it('treats 0 as unlimited', () => {
    expect(isUnlimitedYears(0)).toBe(true);
    expect(isUnlimitedYears(1)).toBe(false);
    expect(isUnlimitedYears(99)).toBe(false);
  });
});

describe('long-game amount caps', () => {
  it('caps yearScale from year 32 on', () => {
    expect(yearScale({ year: 1 })).toBe(1);
    expect(yearScale({ year: 20 })).toBeCloseTo(1 + 0.35 * 19);
    expect(yearScale({ year: 33 })).toBe(YEAR_SCALE_MAX);
    expect(yearScale({ year: 99 })).toBe(YEAR_SCALE_MAX);
    expect(yearScale({ year: 200 })).toBe(YEAR_SCALE_MAX);
  });

  it('clamps permanent price modifiers instead of compounding forever', () => {
    const state = fresh(0);
    applyEffects(data, state, [], [{ op: 'price_mod', industry: 'food', mult: 100 }], 0);
    expect(industryPriceMult(state, 'food')).toBe(PRICE_MOD_MAX);
    applyEffects(data, state, [], [{ op: 'price_mod', industry: 'food', mult: 0.0001 }], 0);
    expect(industryPriceMult(state, 'food')).toBeLessThanOrEqual(PRICE_MOD_MAX);
    expect(industryPriceMult(state, 'food')).toBeGreaterThan(0);
  });

  it('caps stacked industry income modifiers', () => {
    const state = fresh(0);
    state.industryMods = Array.from({ length: 8 }, () => ({
      industry: 'finance' as const,
      mult: 2,
      yearsLeft: 2,
      label: 'test',
    }));
    const perk = perkIndustryMultiplier(characterPerk(data, state, 0), 'finance');
    expect(incomeMultiplier(data, state, 0, 'finance')).toBeCloseTo(INCOME_MOD_MAX * perk);
  });

  it('bounds the recent-event history', () => {
    const state = fresh(0);
    for (let i = 0; i < RECENT_EVENT_HISTORY_CAP * 4; i += 1) {
      markEventUsed(state, { id: `ev-${i}`, once: false } as GameEventDef);
    }
    expect(state.recentEvents).toHaveLength(RECENT_EVENT_HISTORY_CAP);
    expect(state.recentEvents?.[state.recentEvents.length - 1]).toBe(`ev-${RECENT_EVENT_HISTORY_CAP * 4 - 1}`);
  });
});

describe('end_game action', () => {
  it('declares this year final for any human, even out of turn, without consuming rng', () => {
    const state = fresh(0);
    // It is player 0's turn, but the human action may come from the host at any time.
    state.current = 1;
    state.phase = { t: 'turn_start' };
    const before = state.rng;
    const result = step(data, state, 0, { t: 'end_game', mode: 'final_year' });
    expect(result.state.rng).toBe(before);
    expect(result.state.finalYear).toBe(state.year);
    expect(isFinalYearActive(result.state)).toBe(true);
    expect(result.fx.some((fx) => fx.t === 'final_year')).toBe(true);
    expect(state.finalYear).toBeUndefined(); // the input state is never mutated
  });

  it('pins next year when declared in March', () => {
    const state = fresh(0);
    state.month = 3;
    state.year = 9;
    const result = step(data, state, 0, { t: 'end_game', mode: 'final_year' });
    expect(result.state.finalYear).toBe(10);
    expect(isFinalYearActive(result.state)).toBe(false);
    expect(result.fx.some((fx) => fx.t === 'final_year')).toBe(false);
  });

  it('shows the result immediately in now mode', () => {
    const state = fresh(0);
    const result = step(data, state, 0, { t: 'end_game', mode: 'now' });
    expect(result.state.phase.t).toBe('game_over');
    if (result.state.phase.t === 'game_over') {
      expect(result.state.phase.ranking).toHaveLength(state.players.length);
    }
    expect(result.fx.some((fx) => fx.t === 'game_over')).toBe(true);
  });

  it('never lets a CPU end the game and never works in a fixed-year game', () => {
    const unlimited = fresh(0);
    expect(() => step(data, unlimited, 1, { t: 'end_game', mode: 'now' })).toThrowError(EngineError);
    const fixed = fresh(3);
    expect(() => step(data, fixed, 0, { t: 'end_game', mode: 'now' })).toThrowError(EngineError);
  });

  it('rejects an unknown or missing mode at runtime without touching the state', () => {
    // Wire data is not type-checked: anything other than the two documented values must be an
    // `illegal` no-op, not an implicit 'final_year' and not a partially mutated state.
    for (const mode of [undefined, null, '', 'final-year', 'NOW', 0, true, {}]) {
      const state = fresh(0);
      const before = structuredClone(state);
      const action = { t: 'end_game', mode } as unknown as Action;
      let caught: unknown;
      try {
        step(data, state, 0, action);
      } catch (error) {
        caught = error;
      }
      expect(caught).toMatchObject({ name: 'EngineError', code: 'illegal' });
      expect(state).toEqual(before);
    }
  });

  it('keeps playing forever until the declared final year, then ends at its settlement', () => {
    const state = fresh(0);
    state.year = 5;
    state.month = 3;
    state.current = 0;
    state.phase = { t: 'year_end', report: { year: 5, income: [], assets: [], headline: '' } };
    const next = step(data, state, 0, { t: 'ack' });
    expect(next.state.year).toBe(6);
    expect(next.state.phase.t).not.toBe('game_over');

    const final = fresh(0);
    final.year = 5;
    final.month = 3;
    final.current = 0;
    final.finalYear = 5;
    final.phase = { t: 'year_end', report: { year: 5, income: [], assets: [], headline: '' } };
    const ended = step(data, final, 0, { t: 'ack' });
    expect(ended.state.phase.t).toBe('game_over');
  });
});
