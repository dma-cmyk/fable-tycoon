import { describe, expect, it } from 'vitest';
import type { GameState } from './types';
import { fixtureData } from './test-fixture';
import { createGame, step } from './engine';
import { monopolises, ownedProperties, sellPrice } from './economy';
import { GAME_DATA } from '../data/index';
import sellAdviceData from '../data/sellAdvice.json';
import { planAt } from './sellAdviceTestSupport';
import {
  buildSellPlan,
  implementedSellAdvisorCount,
  saleUpdateDiverged,
  SELL_ADVICE_SITUATIONS,
  sellAdviceLine,
  sellAdviceSituation,
  sellAdvisorCharacter,
  sellAdvisorIdFor,
  type SellAdvicePlanView,
  type SellReason,
} from './sellAdvice';

const data = fixtureData;

function fresh(): GameState {
  return createGame(data, {
    years: 3,
    seed: 1,
    players: ['momotaro', 'sinbad', 'alice'].map((characterId, index) => ({
      name: `P${index}`,
      characterId,
      isCpu: index !== 0,
      cpuLevel: 1 as const,
    })),
  }).state;
}

function sellState(cash: number, owner: Record<string, number>): GameState {
  const state = fresh();
  state.players[0].cash = cash;
  state.owner = { ...owner };
  state.phase = { t: 'sell' };
  return state;
}

describe('buildSellPlan: 独占を守る', () => {
  it('独占外の売却だけで足りるなら独占都市に触れない', () => {
    const state = sellState(-10, {
      'tokyo-tower': 0,
      'tokyo-bank': 0,
      'osaka-dotonbori': 0,
    });
    const plan = buildSellPlan(data, state, 0);
    expect(plan.reason).toBe('protect_monopoly');
    expect(plan.items.map((item) => item.propertyId)).toEqual(['osaka-dotonbori']);
    expect(plan.totalAmount).toBeCloseTo(17.5);
    expect(plan.cashAfter).toBeCloseTo(7.5);
    expect(plan.shortfallAfter).toBe(0);
    expect(plan.lostMonopolies).toEqual([]);
  });

  it('独占が一つもなければ通常の売却案', () => {
    const state = sellState(-10, { 'osaka-dotonbori': 0, 'sydney-opera': 0 });
    const plan = buildSellPlan(data, state, 0);
    expect(plan.reason).toBe('normal');
    expect(plan.items.map((item) => item.propertyId)).toEqual(['sydney-opera']);
  });
});

describe('buildSellPlan: 件数最小', () => {
  it('足りる1件があれば1件だけ売る', () => {
    const state = sellState(-20, {
      'sydney-opera': 0,
      'mumbai-studio': 0,
      'mumbai-food': 0,
    });
    const plan = buildSellPlan(data, state, 0);
    expect(plan.items).toHaveLength(1);
    expect(plan.items[0].propertyId).toBe('sydney-opera'); // 21 億円（手取り）
    expect(plan.cashAfter).toBeCloseTo(1);
  });

  it('1件で足りなければ2件の最小件数を選ぶ', () => {
    const state = sellState(-30, {
      'sydney-opera': 0,
      'mumbai-studio': 0,
      'mumbai-food': 0,
    });
    const plan = buildSellPlan(data, state, 0);
    expect(plan.items).toHaveLength(2);
    expect(plan.totalAmount).toBeGreaterThanOrEqual(30);
    expect(plan.cashAfter).toBeGreaterThanOrEqual(0);
  });
});

describe('buildSellPlan: 独占を手放す', () => {
  it('崩す都市数が同じなら、売る件数が少ない都市を選ぶ', () => {
    const state = sellState(-30, {
      'tokyo-tower': 0,
      'tokyo-bank': 0,
      'osaka-dotonbori': 0,
      'osaka-factory': 0,
    });
    const plan = buildSellPlan(data, state, 0);
    expect(plan.reason).toBe('break_monopoly');
    // 東京は銀行 1 件（42）で足りる。大阪は 2 件（21 + 17.5）必要。
    // 上乗せ収益は大阪の方が小さいが、件数最小を優先する。
    expect(plan.items).toHaveLength(1);
    expect(plan.items[0].propertyId).toBe('tokyo-bank');
    expect(plan.lostMonopolies.map((entry) => entry.cityId)).toEqual(['tokyo']);
    // 売った銀行 4.8 + 残るタワーの上乗せ 4/2 = 2
    expect(plan.annualIncomeLost).toBeCloseTo(6.8);
    expect(plan.lostMonopolies[0].bonusLost).toBeCloseTo(2);
  });

  it('件数も同じなら上乗せ収益の小さい都市を選ぶ', () => {
    const state = sellState(-12, {
      'mumbai-studio': 0,
      'mumbai-food': 0,
      'cairo-pyramid': 0,
      'cairo-agri': 0,
    });
    const plan = buildSellPlan(data, state, 0);
    expect(plan.reason).toBe('break_monopoly');
    expect(plan.items).toHaveLength(1);
    expect(plan.items[0].cityId).toBe('cairo'); // カイロの方が上乗せが小さい
    expect(plan.lostMonopolies.map((entry) => entry.cityId)).toEqual(['cairo']);
  });

  it('高額な独占 1 件で済むなら、安い独占＋独占外の複数件より件数を優先する', () => {
    const state = sellState(-30, {
      'tokyo-tower': 0,
      'tokyo-bank': 0,
      'osaka-dotonbori': 0,
      'osaka-factory': 0,
      'mumbai-food': 0, // 独占外の安い 1 件（10.5）
    });
    const plan = buildSellPlan(data, state, 0);
    expect(plan.reason).toBe('break_monopoly');
    // 旧実装は上乗せの小さい大阪を選び、独占外＋大阪の 2 件で 31.5 にしていた。
    // 正しくは東京の銀行 1 件（42）で足りる。
    expect(plan.items).toHaveLength(1);
    expect(plan.items[0].propertyId).toBe('tokyo-bank');
    expect(plan.lostMonopolies.map((entry) => entry.cityId)).toEqual(['tokyo']);
  });

  it('崩す都市数が最小になる（2都市で足りるなら3都市にしない）', () => {
    const state = sellState(-100, {
      'tokyo-tower': 0,
      'tokyo-bank': 0,
      'osaka-dotonbori': 0,
      'osaka-factory': 0,
      'shanghai-port': 0,
      'shanghai-tech': 0,
    });
    const plan = buildSellPlan(data, state, 0);
    expect(plan.reason).toBe('break_monopoly');
    const cities = new Set(plan.items.map((item) => item.cityId));
    expect(cities.size).toBe(2);
    // 東京＋上海は 3 件（42 + 31.5 + 28）で足りる。
    // 東京＋大阪は 4 件必要なので、上乗せが小さくても件数最小を優先する。
    expect(cities).toEqual(new Set(['tokyo', 'shanghai']));
    expect(plan.items).toHaveLength(3);
    expect(plan.cashAfter).toBeGreaterThanOrEqual(0);
  });

  it('独占の一部だけを売る場合は残る物件の上乗せ分も数える', () => {
    const state = sellState(-30, { 'tokyo-tower': 0, 'tokyo-bank': 0 });
    const plan = buildSellPlan(data, state, 0);
    expect(plan.items.map((item) => item.propertyId)).toEqual(['tokyo-bank']);
    // 売った銀行 4.8 + 残るタワーの上乗せ 4/2 = 2
    expect(plan.annualIncomeLost).toBeCloseTo(6.8);
    expect(plan.lostMonopolies[0].bonusLost).toBeCloseTo(2);
  });
});

describe('buildSellPlan: 足りない・境界', () => {
  it('全件でも足りないときは全件を売る案と残債を返す', () => {
    const state = sellState(-1000, { 'tokyo-tower': 0, 'tokyo-bank': 0, 'osaka-dotonbori': 0 });
    const plan = buildSellPlan(data, state, 0);
    expect(plan.reason).toBe('short');
    expect(plan.items).toHaveLength(3);
    expect(plan.shortfallAfter).toBeCloseTo(1000 - 70 - 17.5);
    expect(plan.cashAfter).toBeLessThan(0);
  });

  it('ちょうど払える案を完済として返す（丸めない）', () => {
    // tokyo-bank の手取りは 42。現金 -42 ちょうど。
    const state = sellState(-42, {
      'tokyo-tower': 0,
      'tokyo-bank': 0,
      'osaka-dotonbori': 0,
    });
    const plan = buildSellPlan(data, state, 0);
    expect(plan.items).toHaveLength(1);
    expect(plan.cashAfter).toBeCloseTo(0);
    expect(plan.shortfallAfter).toBe(0);
  });

  it('売る必要がなければ空の案を返す', () => {
    const state = sellState(5, { 'tokyo-tower': 0 });
    const plan = buildSellPlan(data, state, 0);
    expect(plan.items).toEqual([]);
    expect(plan.reason).toBe('normal');
    expect(plan.shortfallAfter).toBe(0);
  });

  it('借金はあるが物件がなければ空の案を返す', () => {
    const state = sellState(-5, {});
    const plan = buildSellPlan(data, state, 0);
    expect(plan.items).toEqual([]);
    expect(plan.shortfallAfter).toBe(5);
  });

  it('同じ状態からは常に同じ案（決定的）', () => {
    const state = sellState(-30, {
      'tokyo-tower': 0,
      'tokyo-bank': 0,
      'osaka-dotonbori': 0,
      'osaka-factory': 0,
      'shanghai-port': 0,
    });
    expect(buildSellPlan(data, state, 0)).toEqual(buildSellPlan(data, structuredClone(state), 0));
  });
});

describe('小さな局面の総当たりとの一致', () => {
  /** 決定的な PRNG（テスト用）。 */
  function rng(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  it('崩す都市数 → 件数の最小を、所有物件の全部分集合の総当たりと比べる', () => {
    const cities = ['tokyo', 'osaka', 'shanghai', 'singapore'];
    let checked = 0;
    for (let seed = 1; seed <= 300; seed += 1) {
      const random = rng(seed * 7919);
      const state = fresh();
      state.owner = {};
      for (const cityId of cities) {
        const city = data.cities.find((entry) => entry.id === cityId);
        if (!city) continue;
        for (const property of city.properties) {
          const roll = random();
          if (roll < 0.58) state.owner[property.id] = 0;
          else if (roll < 0.68) state.owner[property.id] = 1;
        }
      }
      const owned = ownedProperties(data, state, 0);
      if (owned.length < 2 || owned.length > 8) continue;
      const monoCities = new Set(
        data.cities
          .filter((city) => city.properties.length > 0 && monopolises(data, state, 0, city.id))
          .map((city) => city.id),
      );
      const amounts = owned.map((ref) => sellPrice(data, state, ref.property.id));
      const total = amounts.reduce((sum, amount) => sum + amount, 0);
      // 全件で足りない局面は「全件売る」が正解なので別のテストに任せる。
      state.players[0].cash = -Math.min(total - 0.1, 1 + random() * total * 0.9);
      state.phase = { t: 'sell' };

      let best: { cityCount: number; count: number } | null = null;
      for (let mask = 1; mask < 1 << owned.length; mask += 1) {
        let sum = 0;
        let count = 0;
        const touched = new Set<string>();
        for (let index = 0; index < owned.length; index += 1) {
          if ((mask & (1 << index)) === 0) continue;
          sum += amounts[index];
          count += 1;
          touched.add(owned[index].cityId);
        }
        if (state.players[0].cash + sum < 0) continue;
        const cityCount = [...touched].filter((cityId) => monoCities.has(cityId)).length;
        if (!best || cityCount < best.cityCount || (cityCount === best.cityCount && count < best.count)) {
          best = { cityCount, count };
        }
      }

      const plan = buildSellPlan(data, state, 0);
      if (plan.reason === 'short' || !best) continue;
      checked += 1;
      expect(
        { cityCount: plan.lostMonopolies.length, count: plan.items.length },
        `seed ${seed} (owned ${owned.length}, cash ${state.players[0].cash})`,
      ).toEqual(best);
    }
    // 総当たりが成立する局面を十分に含む（空回りしていないこと）。
    expect(checked).toBeGreaterThan(200);
  });
});

describe('おまかせで確定した売却は既存の sell と同じ状態になる', () => {
  it('計画の順に 1 件ずつ step すると、同じアクション列と同一の状態になる', () => {
    const source = sellState(-100, {
      'tokyo-tower': 0,
      'tokyo-bank': 0,
      'osaka-dotonbori': 0,
      'osaka-factory': 0,
    });
    const plan = buildSellPlan(data, source, 0);
    expect(plan.items.length).toBeGreaterThan(1);

    let planned = structuredClone(source);
    for (const item of plan.items) {
      planned = step(data, planned, 0, { t: 'sell', propertyId: item.propertyId }).state;
    }
    let direct = structuredClone(source);
    for (const item of plan.items) {
      direct = step(data, direct, 0, { t: 'sell', propertyId: item.propertyId }).state;
    }

    expect(planned).toEqual(direct);
    expect(planned.players[0].cash).toBeCloseTo(source.players[0].cash + plan.totalAmount);
    for (const item of plan.items) expect(planned.owner[item.propertyId]).toBeUndefined();
    expect(planned.phase.t).not.toBe('sell');
  });

  it('計画の各手取りは sellPrice() と一致する', () => {
    const state = sellState(-50, {
      'tokyo-tower': 0,
      'tokyo-bank': 0,
      'osaka-dotonbori': 0,
      'osaka-factory': 0,
    });
    const plan = buildSellPlan(data, state, 0);
    for (const item of plan.items) {
      expect(item.amount).toBe(sellPrice(data, state, item.propertyId));
    }
    expect(plan.totalAmount).toBeCloseTo(plan.items.reduce((sum, item) => sum + item.amount, 0));
  });
});

describe('自分の送信によらない更新の検知', () => {
  it('直前に送った売却が反映されていれば列を続ける', () => {
    const state = fresh();
    delete state.owner['tokyo-tower'];
    state.players[0].cash = 23;
    expect(
      saleUpdateDiverged(
        { playerId: 0, propertyId: 'tokyo-tower', expectedCashAfter: 23 },
        state,
        [{ t: 'sell', playerId: 0, propertyId: 'tokyo-tower', amount: 28 }],
      ),
    ).toBe(false);
  });

  it('まだ所有している・現金が違う・別の sell が混ざる、のどれでも列を捨てる', () => {
    const owned = fresh();
    owned.owner['tokyo-tower'] = 0;
    expect(
      saleUpdateDiverged(
        { playerId: 0, propertyId: 'tokyo-tower', expectedCashAfter: 23 },
        owned,
        [],
      ),
    ).toBe(true);

    const cashMismatch = fresh();
    delete cashMismatch.owner['tokyo-tower'];
    cashMismatch.players[0].cash = 24;
    expect(
      saleUpdateDiverged(
        { playerId: 0, propertyId: 'tokyo-tower', expectedCashAfter: 23 },
        cashMismatch,
        [],
      ),
    ).toBe(true);

    const otherSell = fresh();
    delete otherSell.owner['tokyo-tower'];
    otherSell.players[0].cash = 23;
    expect(
      saleUpdateDiverged(
        { playerId: 0, propertyId: 'tokyo-tower', expectedCashAfter: 23 },
        otherSell,
        [{ t: 'sell', playerId: 0, propertyId: 'osaka-dotonbori', amount: 17.5 }],
      ),
    ).toBe(true);
  });
});

describe('sellAdviceSituation の境界', () => {
  const base: SellAdvicePlanView = {
    reason: 'protect_monopoly',
    need: 100,
    cashAfter: 0,
    shortfallAfter: 0,
    items: [{}],
    lostMonopolies: [],
  };

  it('protect_monopoly / normal: 支払い後の現金が不足額ちょうどなら ample、次に件数', () => {
    expect(sellAdviceSituation({ ...base, cashAfter: 100 })).toBe('ample');
    expect(sellAdviceSituation({ ...base, cashAfter: 99.999 })).toBe('one');
    expect(sellAdviceSituation({ ...base, cashAfter: 99.999, items: [{}, {}] })).toBe('many');
    expect(sellAdviceSituation({ ...base, reason: 'normal', cashAfter: 100, items: [{}, {}] })).toBe('ample');
    expect(sellAdviceSituation({ ...base, reason: 'normal', cashAfter: 0, items: [{}, {}] })).toBe('many');
  });

  it('break_monopoly: ample が先、その次に手放す街の数（1 つ / 2 つ以上）', () => {
    // 払った後に不足額以上残るなら、街をいくつ手放しても ample。
    expect(sellAdviceSituation({ ...base, reason: 'break_monopoly', cashAfter: 100, lostMonopolies: [{}, {}] })).toBe('ample');
    expect(sellAdviceSituation({ ...base, reason: 'break_monopoly', cashAfter: 99.999, lostMonopolies: [{}] })).toBe('one_city');
    expect(sellAdviceSituation({ ...base, reason: 'break_monopoly', cashAfter: 0, lostMonopolies: [{}, {}] })).toBe('many_cities');
  });

  it('short: 残債が不足額のちょうど半分なら near、超えたら far', () => {
    expect(sellAdviceSituation({ ...base, reason: 'short', cashAfter: -50, shortfallAfter: 50 })).toBe('near');
    expect(sellAdviceSituation({ ...base, reason: 'short', cashAfter: -50.001, shortfallAfter: 50.001 })).toBe('far');
    expect(sellAdviceSituation({ ...base, reason: 'short', cashAfter: -51, shortfallAfter: 51 })).toBe('far');
    expect(sellAdviceSituation({ ...base, reason: 'short', cashAfter: 0, shortfallAfter: 0 })).toBe('near');
  });
});

describe('相談役データ', () => {
  type RawSet = Record<string, unknown>;

  function linesOf(advisorId: string): RawSet {
    return (sellAdviceData.lines as Record<string, RawSet>)[advisorId] ?? {};
  }

  /** 並行作業（SellLinesB）が終わるまでの暫定: 旧 4 行のままの相談役がいる。 */
  function isLegacySet(set: RawSet): boolean {
    return typeof set.protect_monopoly === 'string';
  }

  // 人数や「旧45＋増員×2」の式ではなく、名簿のID集合と配役のID集合を直接比べる。
  // 同数の配役交換や、公開済みの相手の取り違えを見逃さない。
  it('pairs every roster character exactly once and gives every advisor every situation line', () => {
    const rosterIds = new Set(GAME_DATA.characters.map((character) => character.id));
    const pairedIds = new Set(Object.keys(sellAdviceData.pairs));
    expect(pairedIds.size).toBe(rosterIds.size);
    for (const id of rosterIds) expect(pairedIds.has(id), id).toBe(true);
    expect(implementedSellAdvisorCount()).toBe(pairedIds.size);
    const advisorIds = new Set<string>();
    for (const [characterId, advisorId] of Object.entries(sellAdviceData.pairs)) {
      expect(rosterIds.has(characterId), characterId).toBe(true);
      expect(rosterIds.has(advisorId), advisorId).toBe(true);
      expect(advisorIds.has(advisorId), advisorId).toBe(false); // 相手の ID は重複しない
      advisorIds.add(advisorId);
      const set = linesOf(advisorId);
      if (isLegacySet(set)) {
        // 旧 4 行は形だけ確かめる（新形に変わった時点で下の全場面検査が効く）。
        expect(Object.keys(set).sort(), advisorId).toEqual(['break_monopoly', 'normal', 'protect_monopoly', 'short']);
        for (const text of Object.values(set)) expect(typeof text === 'string' && text.length > 0, advisorId).toBe(true);
        continue;
      }
      const all: string[] = [];
      for (const reason of Object.keys(SELL_ADVICE_SITUATIONS) as SellReason[]) {
        for (const situation of SELL_ADVICE_SITUATIONS[reason]) {
          const at = `${advisorId}/${reason}/${situation}`;
          const expected = (set[reason] as Record<string, string>)[situation];
          const line = sellAdviceLine(advisorId, planAt(reason, situation));
          expect(line, at).toBe(expected);
          expect(line, at).toBeTruthy();
          expect(line, at).not.toMatch(/[0-9０-９]/);
          all.push(expected);
        }
      }
      // 11 行が互いに似すぎない（同じ文を並べただけの場面分けを許さない）。
      expect(new Set(all).size, `${advisorId}: duplicated situation lines`).toBe(all.length);
    }
    expect(advisorIds.size).toBe(rosterIds.size);
    for (const id of rosterIds) expect(advisorIds.has(id), id).toBe(true);
  });

  it('keeps each situation line to facts true for that situation', () => {
    // buildSellPlan は都市数・件数・収益・余分な現金を内部で比較するが、相談台詞は
    // 確認の表に出る事実だけを言う。件数・順番・都市名・金額の数字は断定しない。
    // 言ってよいのは one=1件 / many=2件以上 / one_city=1つの街 / many_cities=複数の街 /
    // ample=お釣りに余裕 / near=あと一息 / far=全然届かない、の定性表現だけ。
    const latinOrDigit = /[0-9０-９A-Za-zＡ-Ｚａ-ｚ]/;
    const numbers = /[二三四五六七八九十百千万億兆円]/;
    const order = /大きい|小さい|少ない|多い|最も|最初|最後|順番|順に|方から|件数|都市の数/;
    const debt = /借金|残債/;
    const monopoly = /独占/;
    const residual = /残る収益|残る物件|失う年間収益/;
    const carrier = /肩代わり|立て替え|一緒に背負|私が払|俺が払|僕が払|わしが払/;
    for (const [advisorId, set] of Object.entries(sellAdviceData.lines)) {
      if (isLegacySet(set as RawSet)) continue;
      for (const reason of Object.keys(SELL_ADVICE_SITUATIONS) as SellReason[]) {
        const group = (set as Record<string, Record<string, string>>)[reason];
        for (const situation of SELL_ADVICE_SITUATIONS[reason]) {
          const text = group[situation];
          const at = `${advisorId}.${reason}.${situation}`;
          expect(text, at).not.toMatch(latinOrDigit);
          expect(text, at).not.toMatch(numbers);
          expect(text, at).not.toMatch(order);
          expect(text, at).not.toMatch(carrier);
          // 借金・残債に触れるのは short だけ。
          if (reason !== 'short') expect(text, at).not.toMatch(debt);
          // 独占は守る（protect）か手放す（break）場面だけ。normal は独占が無い。
          if (reason === 'normal' || reason === 'short') expect(text, at).not.toMatch(monopoly);
          // 手放す場面・守る場面で「残る収益」を案内しない。
          if (reason === 'break_monopoly' || reason === 'protect_monopoly') expect(text, at).not.toMatch(residual);
          if (reason === 'break_monopoly') expect(text, at).not.toMatch(/独占.*残る|残る.*独占/);
        }
      }
    }
  });

  it('returns no advisor for an unpaired or unknown character', () => {
    expect(sellAdvisorIdFor('unknown_character')).toBeNull();
    expect(sellAdvisorCharacter(GAME_DATA, 'unknown_character')).toBeNull();
    expect(sellAdvisorIdFor(undefined)).toBeNull();
    expect(sellAdvisorIdFor('momotaro')).toBe('momo_pheasant');
    expect(sellAdvisorCharacter(GAME_DATA, 'momotaro')?.nameJa).toBe('キジ');
  });
});
