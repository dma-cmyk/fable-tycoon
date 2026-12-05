import { describe, expect, it } from 'vitest';
import type { City, GameData, GameState, MoveOption } from '../core/types';
import type { StateView } from '../core/engine';
import { isDrawableCard } from '../core/cards';
import { GAME_DATA } from '../data/index';
import { biasedMoveRecommendation, cityMoveInfo, moveChipPriceLabel, safeMoveRecommendation, shopCardPreviewRows } from './moveChipInfo';

const city: City = {
  id: 'testville',
  nameJa: 'テスト町',
  nameEn: 'Testville',
  country: 'JP',
  countryJa: '日本',
  region: 'east_asia',
  lat: 0,
  lon: 0,
  tier: 2,
  port: false,
  airport: false,
  blurb: 'テスト用。',
  properties: [
    { id: 'testville-1', name: '安い物件', industry: 'food', price: 20, yieldPct: 50 },
    { id: 'testville-2', name: '中くらいの物件', industry: 'tourism', price: 60, yieldPct: 12 },
    { id: 'testville-3', name: '高い物件', industry: 'finance', price: 400, yieldPct: 5 },
  ],
};

const data = { cities: [city], characters: [] } as unknown as GameData;

function gameState(input: {
  cash: number;
  owner?: Record<string, number>;
}): GameState {
  return {
    owner: input.owner ?? {},
    priceMod: {},
    industryMods: [],
    cityMods: [],
    players: [
      { id: 0, characterId: 'me', cash: input.cash },
      { id: 1, characterId: 'rival', cash: 100 },
    ],
  } as unknown as StateView as GameState;
}

describe('cityMoveInfo', () => {
  it('reports the cheapest unowned price and affordability', () => {
    const rich = cityMoveInfo(data, gameState({ cash: 100 }), 0, city);
    expect(rich.cheapest).toBe(20);
    expect(rich.affordable).toBe(true);
    expect(rich.otherOwnerIds).toEqual([]);

    const poor = cityMoveInfo(data, gameState({ cash: 15 }), 0, city);
    expect(poor.cheapest).toBe(20);
    expect(poor.affordable).toBe(false);
  });

  it('lists only other owners and keeps the cheapest still-unowned property', () => {
    const state = gameState({ cash: 30, owner: { 'testville-1': 1, 'testville-2': 0 } });
    const info = cityMoveInfo(data, state, 0, city);
    expect(info.cheapest).toBe(400);
    expect(info.affordable).toBe(false);
    expect(info.otherOwnerIds).toEqual([1]);
    expect(info.total).toBe(3);
  });

  it('has no price when everything is owned', () => {
    const state = gameState({
      cash: 9999,
      owner: { 'testville-1': 1, 'testville-2': 1, 'testville-3': 0 },
    });
    const info = cityMoveInfo(data, state, 0, city);
    expect(info.cheapest).toBe(null);
    expect(info.affordable).toBe(false);
    expect(info.otherOwnerIds).toEqual([1]);
    expect(moveChipPriceLabel(info)).toBe('空きなし');
  });
});

describe('moveChipPriceLabel', () => {
  const base = { otherOwnerIds: [], total: 3 };
  it('marks affordable and out-of-budget prices', () => {
    expect(moveChipPriceLabel({ ...base, cheapest: 25, affordable: true })).toBe('25億 買える');
    expect(moveChipPriceLabel({ ...base, cheapest: 220, affordable: false })).toBe('220億 予算外');
    expect(moveChipPriceLabel({ ...base, cheapest: null, affordable: false })).toBe('空きなし');
  });
});

describe('shopCardPreviewRows', () => {
  const cardData = {
    cities: [],
    characters: [],
    cards: [
      { id: 'rocket', name: '高いカード', desc: '', kind: 'attack', weight: 1, price: 100 },
      { id: 'express2', name: '安いカード', desc: '', kind: 'move', weight: 1, price: 10 },
      { id: 'tariff', name: '最低価格カード', desc: '', kind: 'money', weight: 1, price: 0 },
    ],
  } as unknown as GameData;
  const stateAt = (year: number, cash: number) =>
    ({
      year,
      players: [{ id: 0, characterId: 'me', cash }],
    }) as unknown as StateView;

  it("prices every card at this year's scale, cheapest first", () => {
    const rows = shopCardPreviewRows(cardData, stateAt(3, 100), 0);
    // year 3 → ×1.7; price 0 falls back to the shop's 30億 base.
    expect(rows.map((row) => [row.card.id, row.price])).toEqual([
      ['express2', 17],
      ['tariff', 51],
      ['rocket', 170],
    ]);
  });

  it('marks affordability against the exact price while showing the rounded one', () => {
    const rows = shopCardPreviewRows(cardData, stateAt(1, 9), 0);
    expect(rows.find((row) => row.card.id === 'express2')?.affordable).toBe(false);
    expect(rows.find((row) => row.card.id === 'tariff')?.affordable).toBe(false);
    expect(rows.find((row) => row.card.id === 'rocket')?.affordable).toBe(false);
    const rich = shopCardPreviewRows(cardData, stateAt(1, 30), 0);
    expect(rich.find((row) => row.card.id === 'express2')?.affordable).toBe(true);
    expect(rich.find((row) => row.card.id === 'tariff')?.affordable).toBe(true);
    expect(rich.find((row) => row.card.id === 'rocket')?.affordable).toBe(false);
  });

  it('lists only cards the deck can actually draw (underdog is year-end only)', () => {
    const rows = shopCardPreviewRows(GAME_DATA, stateAt(1, 9999), 0);
    expect(rows.some((row) => row.card.id === 'underdog')).toBe(false);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => isDrawableCard(row.card))).toBe(true);
  });
});

describe('biasedMoveRecommendation', () => {
  const cityOption = (nodeId: string): MoveOption => ({ nodeId, path: [nodeId] });
  const squareOption = (nodeId: string): MoveOption => ({ nodeId, path: [nodeId] });
  const cityInfo = (affordable: boolean) => ({
    cheapest: affordable ? 30 : 900,
    affordable,
    otherOwnerIds: [],
    total: 3,
  });

  it('prefers an affordable city two steps off the shortest path when the race is hopeless', () => {
    const options = [squareOption('s1'), cityOption('c1')];
    const remain: Record<string, number> = { s1: 20, c1: 22 };
    const pick = biasedMoveRecommendation({
      options,
      remainOf: (id) => remain[id] ?? null,
      cityOf: (id) => (id === 'c1' ? city : null),
      infoFor: () => cityInfo(true),
    });
    expect(pick).toBe('c1');
  });

  it('does not detour when the goal is close, but may break an exact distance tie', () => {
    const options = [squareOption('s1'), cityOption('c1'), cityOption('c2')];
    const remain: Record<string, number> = { s1: 5, c1: 5, c2: 7 };
    const pick = biasedMoveRecommendation({
      options,
      remainOf: (id) => remain[id] ?? null,
      cityOf: (id) => (id.startsWith('c') ? city : null),
      infoFor: () => cityInfo(true),
    });
    expect(pick).toBe('c1');
  });

  it('keeps the plain distance pick when the shop is unaffordable or unknown', () => {
    const options = [squareOption('s1'), cityOption('c1')];
    const remain: Record<string, number> = { s1: 20, c1: 22 };
    expect(
      biasedMoveRecommendation({
        options,
        remainOf: (id) => remain[id] ?? null,
        cityOf: (id) => (id === 'c1' ? city : null),
        infoFor: () => cityInfo(false),
      }),
    ).toBe(null);
    expect(
      biasedMoveRecommendation({
        options,
        remainOf: () => null,
        cityOf: () => city,
        infoFor: () => cityInfo(true),
      }),
    ).toBe(null);
  });
});

describe('safeMoveRecommendation (red-square guard, audit 173e G13)', () => {
  const opt = (nodeId: string): MoveOption => ({ nodeId, path: [nodeId] });
  const plain = () => ({ cheapest: 900, affordable: false, otherOwnerIds: [], total: 2 });
  const remainOf = (values: Record<string, number>) => (id: string) => values[id] ?? null;
  const kindOf = (kinds: Record<string, 'red' | 'blue' | 'news' | 'yellow' | 'city'>) => (id: string) =>
    kinds[id] ?? 'blue';

  it('does not fall back to a red square while a harmless candidate exists', () => {
    const options = [opt('red1'), opt('blue1'), opt('news1')];
    const values = { red1: 10, blue1: 12, news1: 13 };
    const mapPick = 'red1';
    const kinds = { red1: 'red', blue1: 'blue', news1: 'news' } as const;
    const pick =
      safeMoveRecommendation({
        options,
        remainOf: remainOf(values),
        cityOf: () => null,
        infoFor: () => plain(),
        kindOf: kindOf(kinds),
      }) ?? mapPick;
    expect(pick).toBe('blue1');
  });

  it('keeps the map distance pick when every candidate is red', () => {
    const options = [opt('red1'), opt('red2')];
    expect(
      safeMoveRecommendation({
        options,
        remainOf: remainOf({ red1: 10, red2: 12 }),
        cityOf: () => null,
        infoFor: () => plain(),
        kindOf: kindOf({ red1: 'red', red2: 'red' }),
      }),
    ).toBe(null);
  });

  it('keeps the affordable-city bias even when the nearest square is a harmless one', () => {
    const options = [opt('blue1'), opt('c1')];
    const pick = safeMoveRecommendation({
      options,
      remainOf: remainOf({ blue1: 20, c1: 22 }),
      cityOf: (id) => (id === 'c1' ? city : null),
      infoFor: () => ({ cheapest: 30, affordable: true, otherOwnerIds: [], total: 3 }),
      kindOf: kindOf({ blue1: 'blue', c1: 'city' }),
    });
    expect(pick).toBe('c1');
  });

  it('applies the same guard to realm exit distances', () => {
    const options = [opt('red1'), opt('blue1')];
    const pick = safeMoveRecommendation({
      options,
      remainOf: remainOf({ red1: 5, blue1: 6 }),
      cityOf: () => null,
      infoFor: () => plain(),
      kindOf: kindOf({ red1: 'red', blue1: 'blue' }),
    });
    expect(pick).toBe('blue1');
  });

  it('ties prefer a station, then the original order', () => {
    const options = [opt('blue1'), opt('city1'), opt('blue2')];
    const pick = safeMoveRecommendation({
      options,
      remainOf: remainOf({ blue1: 8, city1: 8, blue2: 8 }),
      cityOf: (id) => (id === 'city1' ? city : null),
      infoFor: () => plain(),
      kindOf: kindOf({ blue1: 'blue', city1: 'city', blue2: 'blue' }),
    });
    expect(pick).toBe('city1');
  });
});
