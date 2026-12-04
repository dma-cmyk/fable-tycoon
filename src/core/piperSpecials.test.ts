// 取り立て屋の号外（特報 8 本）の統合テスト。
//
// 177e の確認どころ:
//   ① 守り札で止まったら号外を出さない・補正は一度だけ
//   ② 選ばず時間切れ（cpuDecide）と CPU が同じ選択式
//   ③ 記事を開いたまま保存→再開しても金額・札の枚数が変わらない
//   ④ 選んだ後に追加の取り立て・二重の手番送り・二重の演出がない
//   ⑤ 取り立ての口上と確定後の結果が区別できる
// 加えて、ホストだけで決まる決定性と、旧セーブ（eventFlags 無し）でも動くこと。

import { describe, expect, it } from 'vitest';
import type { Fx, GameConfig, GameState } from './types';
import { fixtureData as data } from './test-fixture';
import { createGame, cpuDecide, sanitizeState, step } from './engine';
import { runPiperTurnStart } from './piper';
import { currentPrice, netWorth, sellPrice, yearScale } from './economy';
import { GAME_DATA } from '../data';
import {
  PIPER_ARCHIVE_FEE_EVENT_ID,
  PIPER_CITY_LIQUIDATION_STAY_EVENT_ID,
  PIPER_COMPULSORY_HOLIDAY_EVENT_ID,
  PIPER_GALA_PRESS_BUDGET_EVENT_ID,
  PIPER_GIFT_NAMING_RIGHTS_EVENT_ID,
  PIPER_KING_TAX_HEARING_EVENT_ID,
  PIPER_RECEIPT_ASSET_OPTION_EVENT_ID,
  PIPER_SPECIAL_EVENTS,
  PIPER_SPECIALS,
  PIPER_WRISTBAND_RETURN_EVENT_ID,
} from './piperLines';
import { ARTICLE_COUNTS, articleHint } from '../editorial/catalog';
import {
  piperSpecialChoiceDetails,
  piperSpecialCpuChoice,
  piperSpecialOfferText,
  readPiperSpecialFlags,
} from './piperSpecials';

const specialIds = PIPER_SPECIAL_EVENTS.map((event) => event.id);

function config(levels: Array<1 | 2 | 3> = [1, 1, 1, 1], seed = 1): GameConfig {
  return {
    years: 3,
    seed,
    players: levels.map((cpuLevel, i) => ({
      name: `P${i}`,
      characterId: ['momotaro', 'sinbad', 'alice', 'red_hood'][i],
      isCpu: true,
      cpuLevel,
    })),
  };
}


function firstCityProperties(cityId: string): string[] {
  return data.cities.find((city) => city.id === cityId)?.properties.map((property) => property.id) ?? [];
}

// P07 は「対象が 2 件以上」。テスト用データの都市は 2 件までなので、東京に 3 件目を足す。
const p07Data = structuredClone(data);
p07Data.cities
  .find((city) => city.id === 'tokyo')
  ?.properties.push({ id: 'tokyo-third', name: '東京第三ビル', industry: 'tourism', price: 20, yieldPct: 4 });

interface FoundSpecial {
  state: GameState;
  fx: Fx[];
  outcome: 'continue' | 'skip';
  seed: number;
}

const setups: Record<string, (state: GameState) => void> = {
  [PIPER_WRISTBAND_RETURN_EVENT_ID]: (state) => {
    state.players[0].cash = 200;
    state.players[0].cards = ['express2'];
  },
  [PIPER_ARCHIVE_FEE_EVENT_ID]: (state) => {
    state.players[0].cash = 200;
    state.players[0].cards = ['express2', 'express3', 'stop'];
  },
  [PIPER_GALA_PRESS_BUDGET_EVENT_ID]: (state) => {
    state.players[0].cash = 500;
    state.players[0].cards = ['golden_egg'];
  },
  [PIPER_KING_TAX_HEARING_EVENT_ID]: (state) => {
    state.players[0].cash = 500;
    for (const id of firstCityProperties('tokyo')) state.owner[id] = 0;
    for (const id of firstCityProperties('osaka')) state.owner[id] = 0;
    for (const id of firstCityProperties('shanghai')) state.owner[id] = 0;
  },
  [PIPER_COMPULSORY_HOLIDAY_EVENT_ID]: (state) => {
    state.players[0].cash = 200;
  },
  [PIPER_GIFT_NAMING_RIGHTS_EVENT_ID]: (state) => {
    state.players[0].nodeId = 'c:tokyo';
    state.players[0].cash = 100;
  },
  [PIPER_CITY_LIQUIDATION_STAY_EVENT_ID]: (state) => {
    state.players[0].cash = 500;
    for (const id of firstCityProperties('tokyo')) state.owner[id] = 0;
    state.owner['tokyo-third'] = 0;
  },
  [PIPER_RECEIPT_ASSET_OPTION_EVENT_ID]: (state) => {
    state.players[0].cash = 1000;
    state.owner['osaka-dotonbori'] = 0;
  },
};

const levels: Record<string, 1 | 2 | 3> = {
  [PIPER_WRISTBAND_RETURN_EVENT_ID]: 2,
  [PIPER_ARCHIVE_FEE_EVENT_ID]: 1,
  [PIPER_GALA_PRESS_BUDGET_EVENT_ID]: 3,
  [PIPER_KING_TAX_HEARING_EVENT_ID]: 3,
  [PIPER_COMPULSORY_HOLIDAY_EVENT_ID]: 3,
  [PIPER_GIFT_NAMING_RIGHTS_EVENT_ID]: 1,
  [PIPER_CITY_LIQUIDATION_STAY_EVENT_ID]: 3,
  [PIPER_RECEIPT_ASSET_OPTION_EVENT_ID]: 1,
};

function findSpecial(
  eventId: string,
  options: { human?: boolean; seedMax?: number; level?: 1 | 2 | 3 } = {},
): FoundSpecial | null {
  const setup = setups[eventId];
  const level = options.level ?? levels[eventId];
  const human = options.human ?? true;
  const gameData = eventId === PIPER_CITY_LIQUIDATION_STAY_EVENT_ID ? p07Data : data;
  for (let seed = 1; seed <= (options.seedMax ?? 800); seed += 1) {
    const state = createGame(gameData, config([1, 1, 1, 1], seed)).state;
    setup(state);
    state.current = 0;
    state.piper = { holder: 0, level, heldTurns: 0 };
    state.rng = seed;
    if (human) state.players[0].isCpu = false;
    const fx: Fx[] = [];
    const outcome = runPiperTurnStart(gameData, state, fx);
    const opened = fx.some((f) => f.t === 'event_open' && f.eventId === eventId);
    if (!opened) continue;
    return { state, fx, outcome, seed };
  }
  return null;
}

describe('号外 8 本の基本的な発火', () => {
  it('どの号外も条件を満たす seed で開く（人間）', () => {
    for (const id of specialIds) {
      const found = findSpecial(id);
      expect(found, `${id} did not open`).not.toBeNull();
      const special = found as FoundSpecial;
      expect(special.state.phase.t).toBe('event');
      if (special.state.phase.t === 'event') expect(special.state.phase.eventId).toBe(id);
      expect(special.state.activeEventId).toBe(id);
      expect(special.state.usedOnceEvents).toContain(id);
      expect(special.fx.filter((f) => f.t === 'event_open')).toHaveLength(1);
    }
  });

  it('CPU は即時に同じ号外を解決し、event_open → event_close を残す', () => {
    for (const id of specialIds) {
      const found = findSpecial(id, { human: false });
      expect(found, `${id} did not open for CPU`).not.toBeNull();
      const special = found as FoundSpecial;
      expect(special.state.phase.t).toBe('turn_start');
      const opens = special.fx.filter((f) => f.t === 'event_open');
      expect(opens).toHaveLength(1);
      if (opens[0].t === 'event_open') expect(opens[0].eventId).toBe(id);
      const closeAt = special.fx.findIndex((f) => f.t === 'event_close');
      expect(closeAt).toBeGreaterThan(0);
    }
  });

  it('同じ記事は 2 回開かない（元のいたずらへ戻る）', () => {
    for (const id of specialIds) {
      const found = findSpecial(id);
      if (!found) continue;
      const replay = structuredClone(found.state);
      replay.phase = { t: 'turn_start' };
      replay.activeEventId = null;
      replay.current = 0;
      replay.piper = { holder: 0, level: levels[id], heldTurns: 0 };
      replay.rng = found.seed;
      replay.players[0].isCpu = false;
      const fx: Fx[] = [];
      runPiperTurnStart(data, replay, fx);
      expect(fx.some((f) => f.t === 'event_open' && f.eventId === id)).toBe(false);
    }
  });
});

function configWith(characters: string[], seed = 1): GameConfig {
  return {
    years: 3,
    seed,
    players: characters.map((characterId, i) => ({
      name: `P${i}`,
      characterId,
      isCpu: true,
      cpuLevel: 1 as const,
    })),
  };
}

function rebuildPreOpen(eventId: string, seed: number, characters = ['momotaro', 'sinbad', 'alice', 'red_hood']): GameState {
  const gameData = eventId === PIPER_CITY_LIQUIDATION_STAY_EVENT_ID ? p07Data : data;
  const state = createGame(gameData, configWith(characters, seed)).state;
  setups[eventId](state);
  state.current = 0;
  state.piper = { holder: 0, level: levels[eventId], heldTurns: 0 };
  state.rng = seed;
  state.players[0].isCpu = false;
  return state;
}

function dataFor(eventId: string): typeof data {
  return eventId === PIPER_CITY_LIQUIDATION_STAY_EVENT_ID ? p07Data : data;
}

describe('① 守り札と補正', () => {
  it('弁護士軍団は Lv1/Lv2 の号外を出さず、被害を丸ごと止める', () => {
    const found = findSpecial(PIPER_WRISTBAND_RETURN_EVENT_ID) as FoundSpecial;
    const state = rebuildPreOpen(PIPER_WRISTBAND_RETURN_EVENT_ID, found.seed);
    state.players[0].cards.push('shield');
    const fx: Fx[] = [];
    const outcome = runPiperTurnStart(data, state, fx);
    expect(outcome).toBe('continue');
    expect(fx.some((f) => f.t === 'event_open')).toBe(false);
    expect(state.players[0].cards).not.toContain('shield');
    expect(state.players[0].cash).toBe(200);
    expect(fx.some((f) => f.t === 'cash')).toBe(false);
  });

  it('キングの号外は無防御のときだけ。守り札では通常の災害が半減で 1 回だけ起きる', () => {
    for (const id of [
      PIPER_GALA_PRESS_BUDGET_EVENT_ID,
      PIPER_KING_TAX_HEARING_EVENT_ID,
      PIPER_COMPULSORY_HOLIDAY_EVENT_ID,
      PIPER_CITY_LIQUIDATION_STAY_EVENT_ID,
    ]) {
      const found = findSpecial(id) as FoundSpecial;
      const state = rebuildPreOpen(id, found.seed);
      state.players[0].cards = ['shield'];
      const fx: Fx[] = [];
      runPiperTurnStart(dataFor(id), state, fx);
      expect(fx.some((f) => f.t === 'event_open' && f.eventId === id)).toBe(false);
      expect(state.players[0].cards).not.toContain('shield');
    }
  });

  it('piper_charm の半減は一度だけ効く（P01 の代金と P03 の寄付額）', () => {
    const p01 = findSpecial(PIPER_WRISTBAND_RETURN_EVENT_ID) as FoundSpecial;
    const charm01 = rebuildPreOpen(PIPER_WRISTBAND_RETURN_EVENT_ID, p01.seed, [
      'red_hood',
      'sinbad',
      'alice',
      'momotaro',
    ]);
    const open01: Fx[] = [];
    runPiperTurnStart(data, charm01, open01);
    const flags01 = readPiperSpecialFlags(charm01);
    expect(flags01.cost).toBeCloseTo(10);
    expect(flags01.fee).toBeCloseTo(2.5);
    const paid01 = step(data, charm01, 0, { t: 'choose', index: 0 });
    expect(200 - paid01.state.players[0].cash).toBeCloseTo(10);
    expect(paid01.fx.filter((f) => f.t === 'cash')).toHaveLength(1);

    const p03 = findSpecial(PIPER_GALA_PRESS_BUDGET_EVENT_ID) as FoundSpecial;
    const plain = createGame(data, config([3, 1, 1, 1], p03.seed)).state;
    setups[PIPER_GALA_PRESS_BUDGET_EVENT_ID](plain);
    plain.current = 0;
    plain.piper = { holder: 0, level: 3, heldTurns: 0 };
    plain.rng = p03.seed;
    plain.players[0].isCpu = false;
    const plainFx: Fx[] = [];
    runPiperTurnStart(data, plain, plainFx);
    const plainFlags = readPiperSpecialFlags(plain);

    const charm03 = rebuildPreOpen(PIPER_GALA_PRESS_BUDGET_EVENT_ID, p03.seed, [
      'red_hood',
      'sinbad',
      'alice',
      'momotaro',
    ]);
    const charmFx: Fx[] = [];
    runPiperTurnStart(data, charm03, charmFx);
    const charmFlags = readPiperSpecialFlags(charm03);
    expect(charmFlags.amount).toBeCloseTo((plainFlags.amount ?? 0) * 0.5);
  });
});

describe('② 時間切れと CPU は同じ選択式', () => {
  it('開いた号外に対して cpuDecide が共通の確定式を返し、そのまま解決できる', () => {
    for (const id of specialIds) {
      const found = findSpecial(id) as FoundSpecial;
      const gameData = dataFor(id);
      const action = cpuDecide(gameData, found.state);
      const expected = piperSpecialCpuChoice(gameData, found.state, found.state.players[0], id);
      expect(action).toEqual({ t: 'choose', index: expected });
      const next = step(gameData, found.state, 0, action);
      expect(next.state.activeEventId).toBeNull();
      expect(next.fx.some((f) => f.t === 'event_close')).toBe(true);
      expect(next.state.phase.t === 'event').toBe(false);
    }
  });
});

describe('③ 記事を開いたまま保存→再開', () => {
  it('金額と札の枚数が変わらない（P02 の札数・P08 の請求額）', () => {
    for (const id of [PIPER_ARCHIVE_FEE_EVENT_ID, PIPER_RECEIPT_ASSET_OPTION_EVENT_ID]) {
      const found = findSpecial(id) as FoundSpecial;
      const flags = readPiperSpecialFlags(found.state);
      const details = piperSpecialChoiceDetails(dataFor(id), id, found.state);
      const saved = JSON.parse(JSON.stringify(found.state)) as GameState;
      expect(readPiperSpecialFlags(saved)).toEqual(flags);
      expect(piperSpecialChoiceDetails(dataFor(id), id, saved)).toEqual(details);
      for (const index of [0, 1]) {
        const before = step(dataFor(id), structuredClone(found.state), 0, { t: 'choose', index });
        const after = step(dataFor(id), structuredClone(saved), 0, { t: 'choose', index });
        expect(after.state).toEqual(before.state);
        expect(after.fx).toEqual(before.fx);
      }
    }
  });

  it('P02 は選んだ後も札の枚数と保管料が保存時の値のまま', () => {
    const found = findSpecial(PIPER_ARCHIVE_FEE_EVENT_ID) as FoundSpecial;
    const flags = readPiperSpecialFlags(found.state);
    const handBefore = found.state.players[0].cards.length;
    const cashBefore = found.state.players[0].cash;

    const pay = step(data, structuredClone(found.state), 0, { t: 'choose', index: 1 });
    expect(cashBefore - pay.state.players[0].cash).toBeCloseTo(flags.fee ?? 0);
    expect(pay.state.players[0].cards).toHaveLength(handBefore);

    const discard = step(data, structuredClone(found.state), 0, { t: 'choose', index: 0 });
    expect(discard.state.players[0].cash).toBe(cashBefore);
    expect(discard.state.players[0].cards).toHaveLength(handBefore - (flags.n ?? 0));
    // どちらの選択でも同じ 1 回の並べ替えを消費するので、その後の乱数列は同じ。
    expect(discard.state.rng).toBe(pay.state.rng);
  });

  it('eventFlags の無い旧セーブでも読めて、号外を開いたときに作られる', () => {
    const found = findSpecial(PIPER_WRISTBAND_RETURN_EVENT_ID) as FoundSpecial;
    const state = rebuildPreOpen(PIPER_WRISTBAND_RETURN_EVENT_ID, found.seed);
    delete state.eventFlags;
    expect(readPiperSpecialFlags(state)).toEqual({});
    const fx: Fx[] = [];
    runPiperTurnStart(data, state, fx);
    expect(state.phase.t === 'event' && state.phase.eventId).toBe(PIPER_WRISTBAND_RETURN_EVENT_ID);
    expect(readPiperSpecialFlags(state).cost).toBeCloseTo(20);
    const next = step(data, state, 0, { t: 'choose', index: 1 });
    expect(next.state.phase.t).toBe('turn_start');
    expect(next.state.eventFlags).not.toHaveProperty('piper_special_cost');
  });
});

describe('④ 二重の取り立て・二重の手番送り・二重の演出がない', () => {
  it('P01 の返品は代金 1 回・札 1 枚だけ', () => {
    const found = findSpecial(PIPER_WRISTBAND_RETURN_EVENT_ID) as FoundSpecial;
    const flags = readPiperSpecialFlags(found.state);
    const cashBefore = found.state.players[0].cash;
    const next = step(data, structuredClone(found.state), 0, { t: 'choose', index: 1 });
    expect(next.state.current).toBe(0);
    expect(next.state.phase.t).toBe('turn_start');
    expect(cashBefore - next.state.players[0].cash).toBeCloseTo(flags.fee ?? 0);
    expect(next.state.players[0].cards.filter((cardId) => cardId === 'express2')).toHaveLength(0);
    expect(next.fx.filter((f) => f.t === 'event_close')).toHaveLength(1);
    expect(next.fx.some((f) => f.t === 'piper_disaster' || f.t === 'piper_gift')).toBe(false);
    expect(next.fx.filter((f) => f.t === 'cash' && f.reason === '返品手数料')).toHaveLength(1);
    expect(() => step(data, next.state, next.state.current, { t: 'choose', index: 0 })).toThrow();
  });

  it('P04 の減免は現金 1 回だけ・手番はちょうど 1 回送る', () => {
    const found = findSpecial(PIPER_KING_TAX_HEARING_EVENT_ID) as FoundSpecial;
    const flags = readPiperSpecialFlags(found.state);
    const cashBefore = found.state.players[0].cash;
    const ownedBefore = Object.entries(found.state.owner).filter(([, id]) => id === 0).length;
    const next = step(data, structuredClone(found.state), 0, { t: 'choose', index: 1 });
    expect(next.state.current).toBe(1);
    expect(next.state.phase.t).toBe('turn_start');
    expect(cashBefore - next.state.players[0].cash).toBeCloseTo((flags.amount ?? 0) * 0.75);
    expect(next.state.players[0].skipTurns).toBe(0);
    expect(next.fx.filter((f) => f.t === 'skip' && f.playerId === 0)).toHaveLength(1);
    expect(next.fx.some((f) => f.t === 'sell')).toBe(false);
    expect(Object.entries(next.state.owner).filter(([, id]) => id === 0)).toHaveLength(ownedBefore);
  });

  it('P07 の支払いは物件を売らず、P08 の換金は 1 件だけ', () => {
    const p07 = findSpecial(PIPER_CITY_LIQUIDATION_STAY_EVENT_ID) as FoundSpecial;
    const p07Flags = readPiperSpecialFlags(p07.state);
    const p07Cash = p07.state.players[0].cash;
    const p07Owned = Object.entries(p07.state.owner).filter(([, id]) => id === 0).length;
    const p07Next = step(p07Data, structuredClone(p07.state), 0, { t: 'choose', index: 1 });
    expect(p07Cash - p07Next.state.players[0].cash).toBeCloseTo(p07Flags.amount ?? 0);
    expect(p07Next.fx.some((f) => f.t === 'sell')).toBe(false);
    expect(Object.entries(p07Next.state.owner).filter(([, id]) => id === 0)).toHaveLength(p07Owned);

    const p08 = findSpecial(PIPER_RECEIPT_ASSET_OPTION_EVENT_ID) as FoundSpecial;
    const p08Flags = readPiperSpecialFlags(p08.state);
    const p08Cash = p08.state.players[0].cash;
    const p08Next = step(data, structuredClone(p08.state), 0, { t: 'choose', index: 1 });
    expect(p08Next.fx.filter((f) => f.t === 'sell')).toHaveLength(1);
    expect(p08Next.fx.filter((f) => f.t === 'cash' && f.reason === '取り立て')).toHaveLength(1);
    expect(p08Cash - p08Next.state.players[0].cash).toBeCloseTo(
      (p08Flags.amount ?? 0) - sellPrice(data, p08.state, p08Flags.property ?? ''),
    );
  });
});

describe('P07 を実データの既存物件で開く', () => {
  it('買い上げ応諾と同額支払いで純資産が同じ額だけ減り、取り立ては二重にならない', () => {
    const osaka = GAME_DATA.cities.find((city) => city.id === 'osaka');
    expect(osaka).toBeDefined();
    const properties = osaka?.properties ?? [];

    let opened: FoundSpecial | null = null;
    for (let seed = 1; seed <= 200 && !opened; seed += 1) {
      const state = createGame(GAME_DATA, config([1, 1, 1, 1], seed)).state;
      state.players[0].cash = 5000;
      for (const property of properties) state.owner[property.id] = 0;
      state.current = 0;
      state.piper = { holder: 0, level: 3, heldTurns: 0 };
      state.rng = seed;
      state.players[0].isCpu = false;
      const fx: Fx[] = [];
      runPiperTurnStart(GAME_DATA, state, fx);
      const isOpen = fx.some(
        (f) => f.t === 'event_open' && f.eventId === PIPER_CITY_LIQUIDATION_STAY_EVENT_ID,
      );
      if (isOpen) opened = { state, fx, outcome: 'continue', seed };
    }
    expect(opened, 'P07 did not open with real data').not.toBeNull();
    const { state } = opened as FoundSpecial;
    const flags = readPiperSpecialFlags(state);

    const prices = properties
      .map((property) => ({ id: property.id, value: currentPrice(GAME_DATA, state, property.id) }))
      .sort((a, b) => (a.value !== b.value ? a.value - b.value : a.id.localeCompare(b.id)));
    const take = Math.max(1, Math.ceil(prices.length / 2));
    const sold = prices.slice(0, take);
    const kept = prices.slice(take);
    const total = sold.reduce((sum, item) => sum + item.value, 0);
    const proceeds = sold.reduce((sum, item) => sum + item.value * 0.2, 0);
    const cashBefore = state.players[0].cash;
    const worthBefore = netWorth(GAME_DATA, state, 0);
    const demand = Math.min(total * 0.8, worthBefore * 0.35 * yearScale(state));
    expect(flags.total).toBeCloseTo(total);
    expect(flags.amount).toBeCloseTo(demand);

    const accept = step(GAME_DATA, structuredClone(state), 0, { t: 'choose', index: 0 });
    expect(worthBefore - netWorth(GAME_DATA, accept.state, 0)).toBeCloseTo(demand);
    expect(accept.state.players[0].cash - cashBefore).toBeCloseTo(proceeds);
    for (const item of sold) expect(accept.state.owner[item.id]).not.toBe(0);
    for (const item of kept) expect(accept.state.owner[item.id]).toBe(0);
    expect(accept.fx.some((f) => f.t === 'piper_disaster')).toBe(false);
    expect(accept.fx.filter((f) => f.t === 'event_close')).toHaveLength(1);

    const pay = step(GAME_DATA, structuredClone(state), 0, { t: 'choose', index: 1 });
    expect(worthBefore - netWorth(GAME_DATA, pay.state, 0)).toBeCloseTo(demand);
    expect(cashBefore - pay.state.players[0].cash).toBeCloseTo(demand);
    expect(pay.fx.some((f) => f.t === 'sell' || f.t === 'piper_disaster')).toBe(false);
    for (const item of prices) expect(pay.state.owner[item.id]).toBe(0);
    expect(pay.fx.filter((f) => f.t === 'event_close')).toHaveLength(1);
  });
});

describe('⑤ 口上と確定後の結果が区別できる', () => {
  it('開幕の要求額と、選んだ後の結果が別の文で出る', () => {
    const found = findSpecial(PIPER_WRISTBAND_RETURN_EVENT_ID) as FoundSpecial;
    const flags = readPiperSpecialFlags(found.state);
    const offer = piperSpecialOfferText(data, PIPER_WRISTBAND_RETURN_EVENT_ID, found.state);
    expect(offer).toContain(String(Math.round(flags.cost ?? 0)));
    const details = piperSpecialChoiceDetails(data, PIPER_WRISTBAND_RETURN_EVENT_ID, found.state);
    expect(details?.[0]).toContain(String(Math.round(flags.cost ?? 0)));
    expect(details?.[1]).toContain(String(Math.round(flags.fee ?? 0)));
    const openSay = found.fx.find((f) => f.t === 'say' && f.speaker === 'narrator');
    expect(openSay && openSay.t === 'say' ? openSay.text : '').toContain('返品');

    const next = step(data, structuredClone(found.state), 0, { t: 'choose', index: 0 });
    const resultToasts = next.fx
      .filter((f): f is Extract<Fx, { t: 'toast' }> => f.t === 'toast')
      .map((f) => f.text);
    const result = resultToasts.find((text) => text.includes('買わされた'));
    expect(result).toBeDefined();
    expect(result).not.toBe(offer);
    expect(found.fx.some((f) => f.t === 'toast' && f.text === offer)).toBe(true);
  });

  it('どの号外も実額入りの詳細文を 2 つ返す', () => {
    for (const id of specialIds) {
      const found = findSpecial(id) as FoundSpecial;
      const details = piperSpecialChoiceDetails(dataFor(id), id, found.state);
      expect(details, id).not.toBeNull();
      const both = `${details?.[0] ?? ''} ${details?.[1] ?? ''}`;
      expect(both, id).toContain('億円');
      if (id !== PIPER_ARCHIVE_FEE_EVENT_ID) {
        expect(details?.[0], id).toContain('億円');
        expect(details?.[1], id).toContain('億円');
      }
      expect(piperSpecialOfferText(dataFor(id), id, found.state)).toContain('億円');
    }
  });
});

describe('決定性（主催だけで決まる）', () => {
  it('同じ状態・同じ選択なら、状態も演出も完全に一致する', () => {
    for (const id of specialIds) {
      const found = findSpecial(id) as FoundSpecial;
      const gameData = dataFor(id);
      const index = piperSpecialCpuChoice(gameData, found.state, found.state.players[0], id);
      const a = step(gameData, structuredClone(found.state), 0, { t: 'choose', index });
      const b = step(gameData, structuredClone(found.state), 0, { t: 'choose', index });
      expect(b.state).toEqual(a.state);
      expect(b.fx).toEqual(a.fx);
    }
  });
});


describe('編集部と公開状態', () => {
  it('特報は 10 本（示談・没収＋号外8本）で、それぞれ個別のヒントを持つ', () => {
    expect(ARTICLE_COUNTS.special).toBe(10);
    for (const special of PIPER_SPECIALS) {
      expect(articleHint(special.event)).toBe(special.hint);
    }
    expect(articleHint(PIPER_SPECIAL_EVENTS[0])).not.toBe(
      '取り立て屋のいたずらから生まれる特報。通常の抽選には出ません。',
    );
  });

  it('公開状態にも eventFlags が載り、参加端末でも同じ実額を表示できる', () => {
    for (const id of specialIds) {
      const found = findSpecial(id) as FoundSpecial;
      const publicState = sanitizeState(found.state);
      expect(publicState.eventFlags).toEqual(found.state.eventFlags);
      expect(piperSpecialChoiceDetails(dataFor(id), id, publicState)).toEqual(
        piperSpecialChoiceDetails(dataFor(id), id, found.state),
      );
    }
  });
});
