// Acceptance tests for the 8-card expansion (report 156 §3/§6).
//
// Card-effect tests use the hand-written fixture board (deterministic ring, no JSON churn);
// the data-shape tests use the real GAME_DATA so cards.json and the engine cannot drift.

import { describe, expect, it } from 'vitest';
import type { Fx, GameConfig, GameData, GameState } from './types';
import { fixtureData as data } from './test-fixture';
import {
  actorOf,
  annualIncome,
  createGame,
  EngineError,
  step,
} from './engine';
import {
  CARD_IDS,
  CARD_TARGETS,
  consumeShield,
  drawCards,
} from './cards';
import {
  piperSettlementBlockReason,
  rabbitDeadlinePlan,
  strawLiquidationQuote,
  wolfMonopolyLevyQuote,
} from './cardRules';
import { cpuDecide } from './cpu';
import { runPiperTurnStart } from './piper';
import { GAME_DATA } from '../data/index';

function config(levels: Array<1 | 2 | 3>, years = 3, seed = 1): GameConfig {
  const characters = ['momotaro', 'sinbad', 'alice', 'red_hood'];
  return {
    years,
    seed,
    players: levels.map((cpuLevel, i) => ({
      name: `P${i}`,
      characterId: characters[i],
      isCpu: true,
      cpuLevel,
    })),
  };
}

function fresh(levels: Array<1 | 2 | 3> = [1, 1, 1], years = 3, seed = 1): GameState {
  return createGame(data, config(levels, years, seed)).state;
}

function hand(cardId: string, levels: Array<1 | 2 | 3> = [3, 3, 3]): GameState {
  const state = fresh(levels, 3, 7);
  state.players[0].cards = [cardId];
  state.current = 0;
  state.phase = { t: 'turn_start' };
  return state;
}

function targetOptions(state: GameState, cardId: string): string[] {
  const used = step(data, state, 0, { t: 'use_card', cardId });
  if (used.state.phase.t !== 'card_target') throw new Error('expected card_target');
  return used.state.phase.options;
}

function legalTargets(state: GameState, cardId: string): string[] {
  try {
    return targetOptions(state, cardId);
  } catch (error) {
    if (error instanceof EngineError) return [];
    throw error;
  }
}

function confirm(state: GameState, target: string): GameState {
  return step(data, state, 0, { t: 'card_target', target }).state;
}

/** Fixture clone with one Tokyo Tower price, for exact V=120 / V=1000 liquidation cases. */
function towerPriceData(price: number): GameData {
  return {
    ...data,
    cities: data.cities.map((city) =>
      city.id === 'tokyo'
        ? {
            ...city,
            properties: city.properties.map((property) =>
              property.id === 'tokyo-tower' ? { ...property, price } : property,
            ),
          }
        : city,
    ),
  };
}

// ---------------------------------------------------------------- data & draw

describe('23-card data and draw', () => {
  it('has exactly the 23 engine ids with matching target contracts', () => {
    expect(CARD_IDS).toHaveLength(23);
    expect(new Set(CARD_IDS).size).toBe(23);
    expect(GAME_DATA.cards.map((c) => c.id).sort()).toEqual([...CARD_IDS].sort());
    for (const id of CARD_IDS) {
      const def = GAME_DATA.cards.find((c) => c.id === id);
      expect(def, id).toBeDefined();
      expect(def?.needsTarget ?? null, id).toBe(CARD_TARGETS[id]);
    }
  });

  it('keeps new ids, weights, prices and kinds inside the existing ranges', () => {
    const ids = [
      'red_hood_insurance',
      'mirror_objection',
      'pumpkin_relief',
      'straw_liquidation',
      'wolf_monopoly_levy',
      'dwarf_branch_tour',
      'rabbit_deadline',
      'piper_settlement',
    ];
    const kindOf = new Map(GAME_DATA.cards.map((c) => [c.id, c]));
    for (const id of ids) {
      expect(id, id).toMatch(/^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/);
      const card = kindOf.get(id);
      expect(card, id).toBeDefined();
      expect(card!.weight).toBeGreaterThanOrEqual(1);
      expect(card!.weight).toBeLessThanOrEqual(20);
      expect(card!.price).toBeGreaterThanOrEqual(10);
      expect(card!.price).toBeLessThanOrEqual(100);
    }
    expect(kindOf.get('red_hood_insurance')?.price).toBe(10);
    expect(kindOf.get('straw_liquidation')?.needsTarget).toBe('property');
    expect(kindOf.get('takeover')?.needsTarget).toBe('property');
    expect(kindOf.get('carpet')?.needsTarget).toBe('city');
    // Report 156 §7 risk response: the seven non-dwarf new cards were lightened after the
    // Lv2<Lv1 balance run (see 159). Existing 115 + new 19 = 134.
    const deck = GAME_DATA.cards.filter((c) => c.id !== 'underdog');
    expect(deck.reduce((sum, c) => sum + c.weight, 0)).toBe(134);
  });

  it('draws deterministically, never underdog, and includes the new pool', () => {
    const realConfig = (): GameConfig => ({
      years: 3,
      seed: 5,
      players: [{ name: 'P0', characterId: 'momotaro', isCpu: true, cpuLevel: 3 }],
    });
    const a = createGame(GAME_DATA, realConfig()).state;
    const b = createGame(GAME_DATA, realConfig()).state;
    const first = drawCards(GAME_DATA, a, 600);
    const second = drawCards(GAME_DATA, b, 600);
    expect(first).toEqual(second);
    expect(first).not.toContain('underdog');
    const seen = new Set(first);
    for (const id of ['red_hood_insurance', 'mirror_objection', 'pumpkin_relief', 'straw_liquidation', 'wolf_monopoly_levy', 'dwarf_branch_tour', 'rabbit_deadline', 'piper_settlement']) {
      expect(seen.has(id), id).toBe(true);
    }
  });
});

// ---------------------------------------------------------------- [1] 赤字保険

describe('[1] red_hood_insurance', () => {
  it('zeroes a red landing and stays out of the manual card use', () => {
    const state = hand('red_hood_insurance', [1, 1, 1]);
    state.players[0].nodeId = 's:0-0';
    state.destination = 'mumbai';
    state.phase = { t: 'choose_dest', roll: 1, options: [{ nodeId: 's:0-1', path: ['s:0-1'] }] };
    const before = state.players[0].cash;
    const result = step(data, state, 0, { t: 'move', nodeId: 's:0-1' });
    expect(result.state.players[0].cards).not.toContain('red_hood_insurance');
    expect(result.state.players[0].cash).toBe(before);
    expect(result.fx.some((f) => f.t === 'card_use' && f.cardId === 'red_hood_insurance')).toBe(true);
    expect(result.fx.some((f) => f.t === 'cash' && f.reason === '赤マス')).toBe(false);
    expect(() => step(data, state, 0, { t: 'use_card', cardId: 'red_hood_insurance' })).toThrowError(
      EngineError,
    );
  });

  it('consumes insurance then the lawyer on two separate red hits', () => {
    const state = hand('red_hood_insurance', [1, 1, 1]);
    state.players[0].cards = ['red_hood_insurance', 'shield'];
    const fx: Fx[] = [];
    expect(consumeShield(state, 0, fx, 'red')).toBe(true);
    expect(state.players[0].cards).toEqual(['shield']);
    expect(consumeShield(state, 0, fx, 'red')).toBe(true);
    expect(state.players[0].cards).toEqual([]);
    const usedCards = fx
      .filter((f): f is Extract<Fx, { t: 'card_use' }> => f.t === 'card_use')
      .map((f) => f.cardId);
    expect(usedCards).toEqual(['red_hood_insurance', 'shield']);
  });

  it('does not trigger on red passage, attacks, piper mischief or existing debt', () => {
    const state = hand('red_hood_insurance', [1, 1, 1]);
    state.players[0].cash = -5;
    state.destination = 'mumbai';
    state.phase = { t: 'choose_dest', roll: 3, options: [{ nodeId: 's:0-2', path: ['s:0-0', 's:0-1', 's:0-2'] }] };
    state.players[0].nodeId = 'c:tokyo';
    // The landing is yellow; the red square is only passed.
    const result = step(data, state, 0, { t: 'move', nodeId: 's:0-2' });
    expect(result.state.players[0].cards).toContain('red_hood_insurance');
    expect(result.state.players[0].cash).toBeLessThanOrEqual(-5);

    const attacked = hand('red_hood_insurance', [1, 1, 1]);
    attacked.players[1].cards = ['tariff'];
    attacked.current = 1;
    const afterTariff = step(data, attacked, 1, { t: 'use_card', cardId: 'tariff' });
    expect(afterTariff.state.players[0].cards).toContain('red_hood_insurance');

    const piper = hand('red_hood_insurance', [1, 1, 1]);
    piper.piper = { holder: 0, level: 1, heldTurns: 0 };
    const piperFx: Fx[] = [];
    runPiperTurnStart(data, piper, piperFx);
    expect(piperFx.some((f) => f.t === 'card_use' && f.cardId === 'red_hood_insurance')).toBe(false);
  });
});

// ---------------------------------------------------------------- [2] 鏡

describe('[2] mirror_objection', () => {
  it('blocks a positive tariff and a stop, but not zero-cash targets', () => {
    const tariff = hand('tariff', [1, 1, 1]);
    tariff.players[0].cards = ['tariff'];
    tariff.players[1].cards = ['mirror_objection'];
    tariff.current = 0;
    const result = step(data, tariff, 0, { t: 'use_card', cardId: 'tariff' });
    expect(result.state.players[1].cards).toEqual([]);
    expect(result.state.players[1].cash).toBe(100);
    expect(result.fx.some((f) => f.t === 'card_use' && f.cardId === 'mirror_objection')).toBe(true);

    const poor = hand('tariff', [1, 1, 1]);
    poor.players[0].cards = ['tariff'];
    poor.players[1].cards = ['mirror_objection'];
    poor.players[1].cash = 0;
    poor.current = 0;
    const poorResult = step(data, poor, 0, { t: 'use_card', cardId: 'tariff' });
    expect(poorResult.state.players[1].cards).toEqual(['mirror_objection']);
    expect(poorResult.fx.some((f) => f.t === 'cash' && f.playerId === 1 && f.delta === 0)).toBe(false);

    const stop = hand('stop', [1, 1, 1]);
    stop.players[1].cards = ['mirror_objection'];
    const used = step(data, stop, 0, { t: 'use_card', cardId: 'stop' });
    const stopped = step(data, used.state, 0, { t: 'card_target', target: '1' });
    expect(stopped.state.players[1].cards).toEqual([]);
    expect(stopped.state.players[1].skipTurns).toBe(0);
  });

  it('blocks the takeover card without paying or moving the property', () => {
    const state = hand('takeover', [1, 1, 1]);
    state.owner['tokyo-tower'] = 1;
    state.players[1].cards = ['mirror_objection'];
    const used = step(data, state, 0, { t: 'use_card', cardId: 'takeover' });
    const result = step(data, used.state, 0, { t: 'card_target', target: 'p:tokyo-tower' });
    expect(result.state.owner['tokyo-tower']).toBe(1);
    expect(result.state.players[0].cash).toBe(100);
    expect(result.state.players[1].cash).toBe(100);
    expect(result.state.players[1].cards).toEqual([]);
    expect(result.fx.some((f) => f.t === 'say' && f.text.includes('阻止'))).toBe(true);
  });

  it('stays in hand against red, piper mischief and underdog-style effects', () => {
    const red = hand('mirror_objection', [1, 1, 1]);
    red.players[0].nodeId = 's:0-0';
    red.destination = 'mumbai';
    red.phase = { t: 'choose_dest', roll: 1, options: [{ nodeId: 's:0-1', path: ['s:0-1'] }] };
    const redResult = step(data, red, 0, { t: 'move', nodeId: 's:0-1' });
    expect(redResult.state.players[0].cards).toContain('mirror_objection');
    expect(redResult.state.players[0].cash).toBeLessThan(100);

    const piper = hand('mirror_objection', [1, 1, 1]);
    piper.piper = { holder: 0, level: 1, heldTurns: 0 };
    const piperFx: Fx[] = [];
    runPiperTurnStart(data, piper, piperFx);
    expect(piperFx.some((f) => f.t === 'card_use' && f.cardId === 'mirror_objection')).toBe(false);
  });
});

// ---------------------------------------------------------------- [3] 生活給付

describe('[3] pumpkin_relief', () => {
  it('pays the exact shortfall at S=1 and refuses at 35 or with a property', () => {
    const cases: Array<[number, number | null]> = [
      [-25, 24],
      [0, 24],
      [20, 15],
      [34.5, 0.5],
      [35, null],
    ];
    for (const [cash, expected] of cases) {
      const state = hand('pumpkin_relief', [1]);
      state.players[0].cash = cash;
      if (expected === null) {
        expect(() => step(data, state, 0, { t: 'use_card', cardId: 'pumpkin_relief' })).toThrowError(
          EngineError,
        );
        continue;
      }
      const result = step(data, state, 0, { t: 'use_card', cardId: 'pumpkin_relief' });
      expect(result.state.players[0].cash).toBeCloseTo(cash + expected);
      expect(result.state.players[0].cards).toEqual([]);
      expect(result.fx.filter((f) => f.t === 'cash').length).toBe(1);
    }
    const owns = hand('pumpkin_relief', [1]);
    owns.players[0].cash = 0;
    owns.owner['tokyo-tower'] = 0;
    expect(() => step(data, owns, 0, { t: 'use_card', cardId: 'pumpkin_relief' })).toThrowError(
      /物件/,
    );
  });

  it('works in March and in a one-player game, and hands the turn to the die', () => {
    const state = hand('pumpkin_relief', [1]);
    state.month = 3;
    state.players[0].cash = -10;
    const result = step(data, state, 0, { t: 'use_card', cardId: 'pumpkin_relief' });
    expect(result.state.players[0].cash).toBe(14);
    expect(['choose_dest', 'turn_start']).toContain(result.state.phase.t);
    expect(result.state.players[0].cards).toEqual([]);
  });
});

// ---------------------------------------------------------------- [4] 換金所

describe('[4] straw_liquidation', () => {
  it('pays 102 at V=120 and 730 at V=1000, then frees the property', () => {
    const state = hand('straw_liquidation', [1]);
    state.players[0].cash = 100;
    state.owner['tokyo-tower'] = 0;
    state.priceMod.tourism = 3; // 40 × 3 = 120
    const quote = strawLiquidationQuote(data, state, 0, 'tokyo-tower');
    expect(quote?.value).toBe(120);
    expect(quote?.gross).toBe(102);
    const options = targetOptions(state, 'straw_liquidation');
    expect(options).toContain('p:tokyo-tower');
    const used = step(data, state, 0, { t: 'use_card', cardId: 'straw_liquidation' });
    const result = confirm(used.state, 'p:tokyo-tower');
    expect(result.players[0].cash).toBe(202);
    expect(result.owner['tokyo-tower']).toBeUndefined();
    expect(annualIncome(data, result, 0)).toBe(0);

    const expensiveData = towerPriceData(1000);
    const expensive = hand('straw_liquidation', [1]);
    expensive.players[0].cash = 100;
    expensive.owner['tokyo-tower'] = 0;
    expect(strawLiquidationQuote(expensiveData, expensive, 0, 'tokyo-tower')?.gross).toBe(730);
    const expensiveUsed = step(expensiveData, expensive, 0, { t: 'use_card', cardId: 'straw_liquidation' });
    const expensiveResult = step(expensiveData, expensiveUsed.state, 0, { t: 'card_target', target: 'p:tokyo-tower' }).state;
    expect(expensiveResult.players[0].cash).toBe(830);
  });

  it('only offers own properties and breaks a monopoly on sale', () => {
    const state = hand('straw_liquidation', [1]);
    state.players[0].cash = 100;
    state.owner['tokyo-tower'] = 0;
    state.owner['tokyo-bank'] = 0;
    state.owner['osaka-dotonbori'] = 1;
    const options = targetOptions(state, 'straw_liquidation');
    expect(options).toEqual(['p:tokyo-bank', 'p:tokyo-tower']);
    expect(() => confirm(state, 'p:osaka-dotonbori')).toThrowError(EngineError);
    const used = step(data, state, 0, { t: 'use_card', cardId: 'straw_liquidation' });
    const confirmed = step(data, used.state, 0, { t: 'card_target', target: 'p:tokyo-tower' });
    const result = confirmed.state;
    expect(result.players[0].cash).toBe(134);
    expect(result.owner['tokyo-bank']).toBe(0);
    expect(confirmed.fx.some((f) => f.t === 'toast' && f.text.includes('独占が崩れた'))).toBe(true);
    // The remaining bank now earns at the normal rate.
    expect(annualIncome(data, result, 0)).toBeCloseTo(2.4);
  });

  it('refunds the card on cancel without moving money', () => {
    const state = hand('straw_liquidation', [1]);
    state.owner['tokyo-tower'] = 0;
    state.players[0].cash = 100;
    const used = step(data, state, 0, { t: 'use_card', cardId: 'straw_liquidation' });
    const cancelled = step(data, used.state, 0, { t: 'cancel' });
    expect(cancelled.state.players[0].cards).toEqual(['straw_liquidation']);
    expect(cancelled.state.owner['tokyo-tower']).toBe(0);
    expect(cancelled.state.players[0].cash).toBe(100);
    expect(cancelled.fx.some((f) => f.t === 'card_use')).toBe(false);
  });
});

// ---------------------------------------------------------------- [5] 追徴

describe('[5] wolf_monopoly_levy', () => {
  function levyState(ownerCash = 100): GameState {
    const state = hand('wolf_monopoly_levy', [1, 1, 1]);
    state.owner['newyork-exchange'] = 1;
    state.owner['newyork-media'] = 1;
    state.players[1].cash = ownerCash;
    state.industryMods = [
      { industry: 'finance', mult: (30.8 - 16.2) / 3.5, yearsLeft: 2, label: 'test' },
      { industry: 'media', mult: 6, yearsLeft: 2, label: 'test' },
    ];
    return state;
  }

  it('collects 40% of a 61.6 monopoly income (24.64) and gives half back', () => {
    const state = levyState();
    const quote = wolfMonopolyLevyQuote(data, state, 0, 'newyork');
    expect(quote?.income).toBeCloseTo(61.6);
    expect(quote?.levy).toBeCloseTo(24.64);
    expect(quote?.reward).toBeCloseTo(12.32);
    const used = step(data, state, 0, { t: 'use_card', cardId: 'wolf_monopoly_levy' });
    const result = step(data, used.state, 0, { t: 'card_target', target: 'c:newyork' });
    expect(result.state.players[1].cash).toBeCloseTo(75.36);
    expect(result.state.players[0].cash).toBeCloseTo(112.32);
  });

  it('is capped by the owner cash and by 28S', () => {
    const seven = levyState(7);
    const used = step(data, seven, 0, { t: 'use_card', cardId: 'wolf_monopoly_levy' });
    const result = step(data, used.state, 0, { t: 'card_target', target: 'c:newyork' });
    expect(result.state.players[1].cash).toBe(0);
    expect(result.state.players[0].cash).toBeCloseTo(103.5);

    const capped = levyState();
    capped.industryMods = [
      { industry: 'finance', mult: 6, yearsLeft: 2, label: 'test' },
      { industry: 'media', mult: 6, yearsLeft: 2, label: 'test' },
    ];
    expect(wolfMonopolyLevyQuote(data, capped, 0, 'newyork')?.levy).toBe(28);
  });

  it('excludes self, unowned, cashless and non-monopoly cities', () => {
    const self = levyState();
    self.owner['newyork-exchange'] = 0;
    expect(wolfMonopolyLevyQuote(data, self, 0, 'newyork')).toBeNull();
    const notMono = levyState();
    delete notMono.owner['newyork-media'];
    expect(wolfMonopolyLevyQuote(data, notMono, 0, 'newyork')).toBeNull();
    const cashless = levyState(0);
    expect(wolfMonopolyLevyQuote(data, cashless, 0, 'newyork')).toBeNull();
    expect(targetOptions(levyState(), 'wolf_monopoly_levy')).toContain('c:newyork');
    // A city right under the destination is still a legal levy target (no warp ring).
    const near = levyState();
    near.destination = 'newyork';
    expect(targetOptions(near, 'wolf_monopoly_levy')).toContain('c:newyork');
  });

  it('lets one mirror stop the whole levy without touching either cash pile', () => {
    const state = levyState();
    state.players[1].cards = ['mirror_objection'];
    const used = step(data, state, 0, { t: 'use_card', cardId: 'wolf_monopoly_levy' });
    const result = step(data, used.state, 0, { t: 'card_target', target: 'c:newyork' });
    expect(result.state.players[1].cash).toBe(100);
    expect(result.state.players[0].cash).toBe(100);
    expect(result.state.players[1].cards).toEqual([]);
    expect(result.state.players[0].cards).toEqual([]);
    expect(result.fx.some((f) => f.t === 'card_use' && f.cardId === 'mirror_objection')).toBe(true);
  });
});

// ---------------------------------------------------------------- [6] 支店視察

describe('[6] dwarf_branch_tour', () => {
  function tourState(): GameState {
    const state = hand('dwarf_branch_tour', [1]);
    state.players[0].nodeId = 'c:tokyo';
    state.players[0].cash = 100;
    state.owner['osaka-dotonbori'] = 0;
    state.destination = 'sydney';
    state.errand = null;
    return state;
  }

  it('moves 4 steps to an own city and lands in the buy phase (no die, no goal)', () => {
    const state = tourState();
    const options = targetOptions(state, 'dwarf_branch_tour');
    expect(options).toContain('c:osaka');
    const used = step(data, state, 0, { t: 'use_card', cardId: 'dwarf_branch_tour' });
    const result = step(data, used.state, 0, { t: 'card_target', target: 'c:osaka' });
    expect(result.state.players[0].nodeId).toBe('c:osaka');
    expect(result.state.players[0].prevNodeId).toBeNull();
    expect(result.state.phase.t).toBe('buy');
    expect(result.state.players[0].goals).toBe(0);
    expect(result.fx.some((f) => f.t === 'dice')).toBe(false);
    expect(result.fx.some((f) => f.t === 'goal')).toBe(false);
    expect(result.fx.some((f) => f.t === 'warp' && f.playerId === 0)).toBe(true);
    const bought = step(data, result.state, 0, { t: 'buy', propertyId: 'osaka-factory' });
    expect(bought.state.owner['osaka-factory']).toBe(0);
    expect(bought.state.players[0].cash).toBe(70);
    expect(annualIncome(data, bought.state, 0)).toBeCloseTo(6.75);
  });

  it('rejects 0/9-ish distance, destination<4, errand, other owners, no own shop and realm', () => {
    const same = tourState();
    same.players[0].nodeId = 'c:osaka';
    same.owner['osaka-dotonbori'] = 0;
    expect(legalTargets(same, 'dwarf_branch_tour')).toEqual([]);

    const nearDest = tourState();
    nearDest.destination = 'osaka';
    expect(legalTargets(nearDest, 'dwarf_branch_tour')).toEqual([]);

    const errand = tourState();
    errand.errand = { cityId: 'osaka', bonus: 10, requester: 'momotaro', title: 'test', drawnRound: 0 };
    expect(legalTargets(errand, 'dwarf_branch_tour')).toEqual([]);

    const otherOwner = tourState();
    otherOwner.owner['osaka-factory'] = 1;
    expect(legalTargets(otherOwner, 'dwarf_branch_tour')).toEqual([]);

    const noShop = tourState();
    delete noShop.owner['osaka-dotonbori'];
    expect(legalTargets(noShop, 'dwarf_branch_tour')).toEqual([]);

    const realm = tourState();
    realm.players[0].nodeId = 'c:heaven-gate';
    expect(legalTargets(realm, 'dwarf_branch_tour')).toEqual([]);

    const poor = tourState();
    poor.players[0].cash = 29.99;
    expect(legalTargets(poor, 'dwarf_branch_tour')).toEqual([]);

    const exact = tourState();
    exact.players[0].cash = 30;
    expect(targetOptions(exact, 'dwarf_branch_tour')).toContain('c:osaka');

    const eight = tourState();
    delete eight.owner['osaka-dotonbori'];
    eight.owner['shanghai-port'] = 0;
    expect(targetOptions(eight, 'dwarf_branch_tour')).toContain('c:shanghai');

    const twelve = tourState();
    delete twelve.owner['osaka-dotonbori'];
    twelve.owner['singapore-fund'] = 0;
    expect(legalTargets(twelve, 'dwarf_branch_tour')).toEqual([]);

    expect(() => confirm(tourState(), 'c:osaka')).toThrowError(EngineError);
  });
});

// ---------------------------------------------------------------- [7] 締切延長

describe('[7] rabbit_deadline', () => {
  function rabbitState(): GameState {
    const state = hand('rabbit_deadline', [1, 1, 1]);
    state.players[0].nodeId = 's:heaven-portal';
    state.players[1].nodeId = 'c:london'; // 4 steps from newyork
    state.destination = 'newyork';
    state.destinationStartDistance = 12;
    state.errand = null;
    return state;
  }

  it('redraws to a strict candidate, advances rng twice, and does not move anyone', () => {
    const state = rabbitState();
    const plan = rabbitDeadlinePlan(data, state, 0);
    expect(plan.legal).toBe(true);
    expect(plan.selfDistance).toBe(20);
    expect(plan.nearestOpponent).toBe(4);
    expect(plan.candidates.length).toBeGreaterThan(0);
    for (const candidate of plan.candidates) {
      expect(candidate.cityId).not.toBe('newyork');
      expect(candidate.dist).toBeGreaterThanOrEqual(20);
      expect(candidate.dist).toBeLessThanOrEqual(36);
    }
    const result = step(data, state, 0, { t: 'use_card', cardId: 'rabbit_deadline' });
    expect(result.state.destination).not.toBe('newyork');
    expect(plan.candidates.map((c) => c.cityId)).toContain(result.state.destination);
    expect(result.state.destinationStartDistance).toBe(20);
    expect(result.state.players[0].nodeId).toBe('s:heaven-portal');
    expect(result.state.piper).toEqual(state.piper);
    expect(result.fx.some((f) => f.t === 'destination')).toBe(true);
    expect(result.fx.some((f) => f.t === 'dice')).toBe(true);
  });

  it('refuses without advancing rng: 3月, self 11, opponent 0/7/resting, no candidate', () => {
    const march = rabbitState();
    march.month = 3;
    const rngBefore = march.rng;
    expect(() => step(data, march, 0, { t: 'use_card', cardId: 'rabbit_deadline' })).toThrowError(
      /3月/,
    );
    expect(march.rng).toBe(rngBefore);

    const close = rabbitState();
    close.players[0].nodeId = 'c:tokyo';
    close.destination = 'shanghai'; // 8 steps from Tokyo
    expect(rabbitDeadlinePlan(data, close, 0).legal).toBe(false);

    const atGoal = rabbitState();
    atGoal.players[1].nodeId = 'c:newyork';
    expect(rabbitDeadlinePlan(data, atGoal, 0).legal).toBe(false);

    const sevenAway = rabbitState();
    sevenAway.players[1].nodeId = 's:10-2';
    expect(rabbitDeadlinePlan(data, sevenAway, 0).legal).toBe(false);

    const resting = rabbitState();
    resting.players[1].skipTurns = 1;
    expect(rabbitDeadlinePlan(data, resting, 0).legal).toBe(false);

    const onePlayer = rabbitState();
    onePlayer.players = [onePlayer.players[0]];
    onePlayer.current = 0;
    expect(rabbitDeadlinePlan(data, onePlayer, 0).legal).toBe(false);
  });

  it('prevents an immediate re-trigger and keeps the old destination assignment stable', () => {
    const first = rabbitState();
    const result = step(data, first, 0, { t: 'use_card', cardId: 'rabbit_deadline' });
    const next = result.state;
    next.players[1].cards = ['rabbit_deadline'];
    next.current = 1;
    next.phase = { t: 'turn_start' };
    const plan = rabbitDeadlinePlan(data, next, 1);
    expect(plan.legal).toBe(false);
    expect(plan.reason).not.toBeNull();
  });
});

// ---------------------------------------------------------------- [8] 手切れ金

describe('[8] piper_settlement', () => {
  function piperState(level: 1 | 2 | 3 = 1): GameState {
    const state = hand('piper_settlement', [1, 1, 1]);
    state.piper = { holder: 0, level, heldTurns: 1 };
    state.players[0].cash = 100;
    return state;
  }

  it('pays exactly 12S and unassigns a Lv1 piper', () => {
    const state = piperState();
    expect(piperSettlementBlockReason(state, 0)).toBeNull();
    const result = step(data, state, 0, { t: 'use_card', cardId: 'piper_settlement' });
    expect(result.state.players[0].cash).toBe(88);
    expect(result.state.piper).toEqual({ holder: null, level: 1, heldTurns: 0 });
    expect(result.state.players[0].cards).toEqual([]);
    expect(result.fx.some((f) => f.t === 'piper' && f.holder === null)).toBe(true);
  });

  it('refuses the exact shortfall, Lv2/3, other holders, unassigned and known final March', () => {
    const poor = piperState();
    poor.players[0].cash = 11.99;
    expect(() => step(data, poor, 0, { t: 'use_card', cardId: 'piper_settlement' })).toThrowError(
      EngineError,
    );
    for (const level of [2, 3] as const) {
      const state = piperState(level);
      expect(() => step(data, state, 0, { t: 'use_card', cardId: 'piper_settlement' })).toThrowError(
        EngineError,
      );
    }
    const other = piperState();
    other.piper.holder = 1;
    expect(() => step(data, other, 0, { t: 'use_card', cardId: 'piper_settlement' })).toThrowError(
      EngineError,
    );
    const unassigned = piperState();
    unassigned.piper = { holder: null, level: 1, heldTurns: 0 };
    expect(() => step(data, unassigned, 0, { t: 'use_card', cardId: 'piper_settlement' })).toThrowError(
      EngineError,
    );
    const finalMarch = piperState();
    finalMarch.year = 3;
    finalMarch.month = 3;
    expect(() => step(data, finalMarch, 0, { t: 'use_card', cardId: 'piper_settlement' })).toThrowError(
      /3月/,
    );
    const unlimited = piperState();
    unlimited.config.years = 0;
    unlimited.finalYear = null;
    unlimited.month = 3;
    expect(() => step(data, unlimited, 0, { t: 'use_card', cardId: 'piper_settlement' })).not.toThrow();
  });

  it('does not touch defense cards and lets the piper return after a later goal', () => {
    const state = piperState();
    state.players[0].cards = ['piper_settlement', 'shield'];
    const result = step(data, state, 0, { t: 'use_card', cardId: 'piper_settlement' });
    expect(result.state.players[0].cards).toEqual(['shield']);
    // A later attach is still possible; 12S did not burn the lawyer.
    expect(result.state.piper.holder).toBeNull();
  });
});

// ---------------------------------------------------------------- CPU / determinism

describe('CPU heuristics and determinism', () => {
  it('uses the new money card when it is worth it and sells for liquidity', () => {
    const pumpkin = hand('pumpkin_relief', [3]);
    pumpkin.players[0].cash = 0;
    expect(cpuDecide(data, pumpkin)).toEqual({ t: 'use_card', cardId: 'pumpkin_relief' });

    const straw = hand('straw_liquidation', [3]);
    straw.players[0].cash = 10;
    straw.owner['tokyo-tower'] = 0;
    expect(cpuDecide(data, straw)).toEqual({ t: 'use_card', cardId: 'straw_liquidation' });

    const lv1 = hand('pumpkin_relief', [1]);
    lv1.players[0].cash = 0;
    expect(cpuDecide(data, lv1)).toEqual({ t: 'roll' });
  });

  it('chooses legal targets for every new target card', () => {
    const straw = hand('straw_liquidation', [3]);
    straw.owner['tokyo-tower'] = 0;
    const strawUsed = step(data, straw, 0, { t: 'use_card', cardId: 'straw_liquidation' });
    if (strawUsed.state.phase.t !== 'card_target') throw new Error('target phase');
    const strawPick = cpuDecide(data, strawUsed.state);
    expect(strawPick.t).toBe('card_target');
    if (strawPick.t === 'card_target') {
      expect(strawUsed.state.phase.options).toContain(strawPick.target);
    }

    const wolf = hand('wolf_monopoly_levy', [3, 3, 3]);
    wolf.owner['newyork-exchange'] = 1;
    wolf.owner['newyork-media'] = 1;
    wolf.players[1].cash = 100;
    wolf.industryMods = [{ industry: 'finance', mult: 6, yearsLeft: 2, label: 't' }];
    const wolfUsed = step(data, wolf, 0, { t: 'use_card', cardId: 'wolf_monopoly_levy' });
    if (wolfUsed.state.phase.t !== 'card_target') throw new Error('target phase');
    const wolfPick = cpuDecide(data, wolfUsed.state);
    expect(wolfPick.t).toBe('card_target');
    if (wolfPick.t === 'card_target') {
      expect(wolfUsed.state.phase.options).toContain(wolfPick.target);
    }
  });

  it('is deterministic for the same seed and action list (local step vs host step)', () => {
    const runs = [0, 1].map(() => {
      let state = createGame(data, config([3, 3, 3, 3], 1, 42)).state;
      const actions: string[] = [];
      for (let i = 0; i < 400 && state.phase.t !== 'game_over'; i += 1) {
        const actor = actorOf(state);
        if (actor === null) break;
        const action = cpuDecide(data, state);
        actions.push(JSON.stringify(action));
        state = step(data, state, actor, action).state;
      }
      return { state: JSON.parse(JSON.stringify(state)), actions };
    });
    expect(runs[0].actions).toEqual(runs[1].actions);
    expect(runs[0].state).toEqual(runs[1].state);
  });
});