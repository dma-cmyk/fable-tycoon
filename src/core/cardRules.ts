// Rules and read-only quotes for the 23-card expansion (report 156 §3).
//
// Every function takes `StateView` so the host engine, the CPU and the UI read the same
// candidates and amounts. Nothing here mutates state or consumes randomness: the engine calls
// these to validate, then applies the effect itself (and draws the destination once).

import type { City, GameData, StateView } from './types';
import {
  cityModMultiplier,
  currentPrice,
  findProperty,
  incomeMultiplier,
  monopolises,
  ownCount,
  ownedProperties,
  propertyAnnualIncome,
  purchasePrice,
  sellPrice,
  yearScale,
} from './economy';
import { nodeForCity, shortestDistance } from './graph';
import { effectiveDistance, nodeRealm } from './realm';
import { WARP_MIN_DEST_STEPS } from './warpRules';
import { plannedFinalYear, settlementsRemaining } from './years';

export type CardBlockReason = string | null;

/** Cards that are never played from the hand: they fire on their trigger and leave the hand. */
export const AUTO_CARDS: Readonly<Record<string, true>> = {
  shield: true,
  red_hood_insurance: true,
  mirror_objection: true,
};

export function isAutoCard(cardId: string): boolean {
  return AUTO_CARDS[cardId] === true;
}

export interface CardAvailability {
  ok: boolean;
  reason: CardBlockReason;
}

// ---------------------------------------------------------------- 3. pumpkin_relief

export const PUMPKIN_CASH_FLOOR = 35;
export const PUMPKIN_RELIEF_MAX = 24;

export interface PumpkinReliefQuote {
  amount: number;
  reason: CardBlockReason;
}

/** 無物件・現金35S未満なら、不足分を最大24Sまで。借金でも受取は24Sを超えない。 */
export function pumpkinReliefQuote(
  data: GameData,
  state: StateView,
  playerId: number,
): PumpkinReliefQuote {
  const player = state.players[playerId];
  if (!player) return { amount: 0, reason: 'プレイヤーが見つかりません' };
  if (ownedProperties(data, state, playerId).length > 0) {
    return { amount: 0, reason: '物件を持っていると使えません' };
  }
  const scale = yearScale(state);
  const floor = PUMPKIN_CASH_FLOOR * scale;
  if (player.cash >= floor) return { amount: 0, reason: '所持金が足りているので使えません' };
  const amount = Math.min(PUMPKIN_RELIEF_MAX * scale, floor - Math.max(0, player.cash));
  return amount > 0 ? { amount, reason: null } : { amount: 0, reason: '受け取れる額がありません' };
}

// ---------------------------------------------------------------- 4. straw_liquidation

export interface StrawLiquidationQuote {
  propertyId: string;
  cityId: string;
  /** 時価 V */
  value: number;
  /** 通常売却額 (0.7V) */
  baseSale: number;
  /** 割増金 min(0.15V, 30S) */
  bonus: number;
  /** 実際に受け取る額 baseSale + bonus */
  gross: number;
  /** 売るとこの都市の独占が崩れる */
  breaksMonopoly: boolean;
}

export function strawLiquidationQuote(
  data: GameData,
  state: StateView,
  playerId: number,
  propertyId: string,
): StrawLiquidationQuote | null {
  if (state.owner[propertyId] !== playerId) return null;
  const ref = findProperty(data, propertyId);
  if (!ref) return null;
  const value = currentPrice(data, state, propertyId);
  const baseSale = sellPrice(data, state, propertyId);
  const bonus = Math.min(0.15 * value, 30 * yearScale(state));
  return {
    propertyId,
    cityId: ref.cityId,
    value,
    baseSale,
    bonus,
    gross: baseSale + bonus,
    breaksMonopoly: monopolises(data, state, playerId, ref.cityId),
  };
}

export function strawLiquidationTargets(
  data: GameData,
  state: StateView,
  playerId: number,
): string[] {
  return ownedProperties(data, state, playerId)
    .map((ref) => `p:${ref.property.id}`)
    .sort();
}

/** CPU の「売って得か」: 失う時価・独占収益と受取額を同じ物差しで比べる。 */
export function strawLiquidationCpuScore(
  data: GameData,
  state: StateView,
  playerId: number,
  quote: StrawLiquidationQuote,
): { holdValue: number; net: number } {
  const city = data.cities.find((c) => c.id === quote.cityId);
  const remaining = settlementsRemaining(state);
  let lostIncome = 0;
  if (city) {
    for (const property of city.properties) {
      if (state.owner[property.id] !== playerId) continue;
      const income = propertyAnnualIncome(data, state, playerId, property, city.id);
      // The sold property loses all of its income; the rest of a broken monopoly loses half.
      if (property.id === quote.propertyId) lostIncome += income;
      else if (quote.breaksMonopoly) lostIncome += income / 2;
    }
  }
  const holdValue = quote.value - quote.gross + lostIncome * remaining;
  return { holdValue, net: quote.gross - 2 * holdValue };
}

// ---------------------------------------------------------------- 5. wolf_monopoly_levy

export const WOLF_LEVY_SHARE = 0.4;
export const WOLF_LEVY_CAP = 28;
export const WOLF_LEVY_REWARD_SHARE = 0.5;

export interface WolfLevyQuote {
  cityId: string;
  ownerId: number;
  /** その都市の当年の年収（独占2倍込み） */
  income: number;
  /** 相手の現金から引く額 */
  levy: number;
  /** 自分の報酬 */
  reward: number;
}

export function wolfMonopolyLevyQuote(
  data: GameData,
  state: StateView,
  playerId: number,
  cityId: string,
): WolfLevyQuote | null {
  const city = data.cities.find((c) => c.id === cityId);
  if (!city || city.properties.length === 0 || nodeForCity(data, cityId) === null) return null;
  const ownerId = state.owner[city.properties[0].id];
  if (ownerId === undefined || ownerId === playerId) return null;
  if (!monopolises(data, state, ownerId, cityId)) return null;
  const owner = state.players[ownerId];
  if (!owner || owner.cash <= 0) return null;
  let income = 0;
  for (const property of city.properties) {
    income += propertyAnnualIncome(data, state, ownerId, property, cityId);
  }
  const levy = Math.min(
    income * WOLF_LEVY_SHARE,
    WOLF_LEVY_CAP * yearScale(state),
    owner.cash,
  );
  if (!(levy > 0)) return null;
  return { cityId, ownerId, income, levy, reward: levy * WOLF_LEVY_REWARD_SHARE };
}

export function wolfMonopolyLevyTargets(
  data: GameData,
  state: StateView,
  playerId: number,
): string[] {
  const out: string[] = [];
  for (const city of data.cities) {
    if (wolfMonopolyLevyQuote(data, state, playerId, city.id)) out.push(`c:${city.id}`);
  }
  return out.sort();
}

// ---------------------------------------------------------------- 6. dwarf_branch_tour

export interface DwarfTourQuote {
  cityId: string;
  nodeId: string;
  /** 現在地からの歩数（1〜8） */
  steps: number;
  /** 着地後の目的地までの歩数 */
  stepsToDestination: number;
  ownCount: number;
  emptyCount: number;
  /** 空き全件の購入総額 */
  emptyTotal: number;
  /** 空き物件のうち、いま買える最安値 */
  cheapest: number | null;
  /** 空き全件を買って独占を完成できる（現金 >= 合計 + 留保） */
  completesMonopoly: boolean;
  /** 完成した場合の1期の増収 */
  monopolyGain: number;
  /** いまの年収（その都市） */
  currentIncome: number;
}

function cityIncomeWithMonopoly(
  data: GameData,
  state: StateView,
  playerId: number,
  city: City,
  monopoly: boolean,
): number {
  const mult = monopoly ? 2 : 1;
  return city.properties.reduce(
    (sum, property) =>
      sum +
      ((property.price * property.yieldPct) / 100) *
        incomeMultiplier(data, state, playerId, property.industry) *
        mult *
        cityModMultiplier(state, city.id),
    0,
  );
}

export function dwarfTourQuote(
  data: GameData,
  state: StateView,
  playerId: number,
  cityId: string,
  reserve = 0,
): DwarfTourQuote | null {
  const player = state.players[playerId];
  if (!player || nodeRealm(data, player.nodeId) !== 'world') return null;
  const city = data.cities.find((c) => c.id === cityId);
  if (!city || city.realm !== undefined) return null;
  if (state.errand?.cityId === cityId) return null;
  const nodeId = nodeForCity(data, cityId);
  if (!nodeId) return null;
  const steps = shortestDistance(data, player.nodeId, nodeId);
  if (!Number.isFinite(steps) || steps < 1 || steps > 8) return null;
  const destNode = nodeForCity(data, state.destination);
  if (!destNode) return null;
  const stepsToDestination = effectiveDistance(data, nodeId, destNode);
  if (!Number.isFinite(stepsToDestination) || stepsToDestination < WARP_MIN_DEST_STEPS) return null;
  const own = ownCount(data, state, playerId, cityId);
  if (own < 1) return null;
  let others = 0;
  let empty = 0;
  const emptyPrices: number[] = [];
  for (const property of city.properties) {
    const owner = state.owner[property.id];
    if (owner === undefined) {
      empty += 1;
      emptyPrices.push(purchasePrice(data, state, playerId, property.id));
    } else if (owner !== playerId) {
      others += 1;
    }
  }
  if (others > 0 || empty === 0) return null;
  const affordable = emptyPrices.filter((price) => price <= player.cash);
  if (affordable.length === 0) return null;
  const total = emptyPrices.reduce((sum, price) => sum + price, 0);
  const completesMonopoly = player.cash - total >= reserve;
  const currentIncome = cityIncomeWithMonopoly(data, state, playerId, city, false);
  const monopolyIncome = completesMonopoly ? cityIncomeWithMonopoly(data, state, playerId, city, true) : 0;
  return {
    cityId,
    nodeId,
    steps,
    stepsToDestination,
    ownCount: own,
    emptyCount: empty,
    emptyTotal: total,
    cheapest: Math.min(...emptyPrices),
    completesMonopoly,
    monopolyGain: completesMonopoly ? monopolyIncome - currentIncome : 0,
    currentIncome,
  };
}

export function dwarfTourTargets(
  data: GameData,
  state: StateView,
  playerId: number,
  reserve = 0,
): string[] {
  const out: string[] = [];
  for (const city of data.cities) {
    if (dwarfTourQuote(data, state, playerId, city.id, reserve)) out.push(`c:${city.id}`);
  }
  return out.sort();
}

// ---------------------------------------------------------------- 7. rabbit_deadline

export const RABBIT_SELF_MIN = 12;
export const RABBIT_OPPONENT_MAX = 6;
export const RABBIT_CANDIDATE_SELF_MIN = 20;
export const RABBIT_CANDIDATE_SELF_MAX = 36;
export const RABBIT_CANDIDATE_OTHERS_MIN = 14;

export interface RabbitCandidate {
  cityId: string;
  nodeId: string;
  dist: number;
  tier: 1 | 2 | 3;
}

export interface RabbitDeadlinePlan {
  legal: boolean;
  reason: CardBlockReason;
  selfDistance: number;
  nearestOpponent: number | null;
  candidates: RabbitCandidate[];
}

/** Candidates only; the engine sorts them by ASCII city id and calls weightedPick once. */
export function rabbitDeadlinePlan(
  data: GameData,
  state: StateView,
  playerId: number,
): RabbitDeadlinePlan {
  const player = state.players[playerId];
  const empty = { legal: false, reason: 'プレイヤーが見つかりません', selfDistance: Infinity, nearestOpponent: null, candidates: [] };
  if (!player) return empty;
  if (state.month === 3) return { ...empty, reason: '3月は使えません' };
  if (state.players.length < 2) return { ...empty, reason: '1人では使えません' };
  const destNode = nodeForCity(data, state.destination);
  if (!destNode) return { ...empty, reason: '目的地がありません' };
  const selfDistance = effectiveDistance(data, player.nodeId, destNode);
  if (!Number.isFinite(selfDistance)) {
    return { ...empty, reason: '目的地までの距離が読めません' };
  }
  if (selfDistance < RABBIT_SELF_MIN) {
    return { ...empty, selfDistance, reason: `自分が目的地から${RABBIT_SELF_MIN}マス以上離れていません` };
  }
  let nearestOpponent: number | null = null;
  for (const other of state.players) {
    if (other.id === playerId || other.skipTurns > 0) continue;
    const d = effectiveDistance(data, other.nodeId, destNode);
    if (!Number.isFinite(d) || d < 1 || d > RABBIT_OPPONENT_MAX) continue;
    nearestOpponent = nearestOpponent === null ? d : Math.min(nearestOpponent, d);
  }
  if (nearestOpponent === null) {
    return { ...empty, selfDistance, reason: `${RABBIT_OPPONENT_MAX}マス以内に競争相手がいません` };
  }

  const candidates: RabbitCandidate[] = [];
  for (const city of data.cities) {
    if (city.realm !== undefined || city.id === state.destination) continue;
    if (state.errand?.cityId === city.id) continue;
    const nodeId = nodeForCity(data, city.id);
    if (!nodeId) continue;
    const dist = effectiveDistance(data, player.nodeId, nodeId);
    if (!Number.isFinite(dist) || dist < RABBIT_CANDIDATE_SELF_MIN || dist > RABBIT_CANDIDATE_SELF_MAX) continue;
    let everyoneFar = true;
    for (const other of state.players) {
      const d = effectiveDistance(data, other.nodeId, nodeId);
      if (!Number.isFinite(d) || d < RABBIT_CANDIDATE_OTHERS_MIN) {
        everyoneFar = false;
        break;
      }
    }
    if (!everyoneFar) continue;
    candidates.push({ cityId: city.id, nodeId, dist, tier: city.tier });
  }
  candidates.sort((a, b) => (a.cityId < b.cityId ? -1 : a.cityId > b.cityId ? 1 : 0));
  return {
    legal: candidates.length > 0,
    reason: candidates.length > 0 ? null : '条件を満たす目的地がありません',
    selfDistance,
    nearestOpponent,
    candidates,
  };
}

/** Existing range weights: tier 1/2/3 = 1.35/1.15/1, assigned distance 24–32 = 1.3 else 0.8. */
export function rabbitCandidateWeight(candidate: RabbitCandidate): number {
  const tier = candidate.tier === 1 ? 1.35 : candidate.tier === 2 ? 1.15 : 1;
  const band = candidate.dist >= 24 && candidate.dist <= 32 ? 1.3 : 0.8;
  return tier * band;
}

// ---------------------------------------------------------------- 8. piper_settlement

export const PIPER_SETTLEMENT_COST = 12;

export function piperSettlementCost(state: StateView): number {
  return PIPER_SETTLEMENT_COST * yearScale(state);
}

/** The last month of a known final year; unlimited games without an announced end stay open. */
export function isKnownFinalMarch(state: StateView): boolean {
  const finalYear = plannedFinalYear(state);
  return finalYear !== null && state.year >= finalYear && state.month === 3;
}

export function piperSettlementBlockReason(state: StateView, playerId: number): CardBlockReason {
  const player = state.players[playerId];
  if (!player) return 'プレイヤーが見つかりません';
  if (state.piper.holder !== playerId) return '取り立て屋に憑かれていません';
  if (state.piper.level !== 1) return '取り立て屋がLv2以上なので手切れ金では逃げられません';
  if (player.cash < piperSettlementCost(state)) return '手切れ金の現金が足りません';
  if (isKnownFinalMarch(state)) return '最終年度の3月は使えません';
  return null;
}

// ---------------------------------------------------------------- hand / availability

/** Per-card legality for the turn-start hand. `null` means the card can be played now. */
export function cardUseBlockReason(
  data: GameData,
  state: StateView,
  playerId: number,
  cardId: string,
): CardBlockReason {
  const player = state.players[playerId];
  if (!player) return 'プレイヤーが見つかりません';
  if (!player.cards.includes(cardId)) return '手札にありません';
  if (isAutoCard(cardId)) return '自動発動';
  switch (cardId) {
    case 'pumpkin_relief':
      return pumpkinReliefQuote(data, state, playerId).reason;
    case 'straw_liquidation':
      return strawLiquidationTargets(data, state, playerId).length > 0
        ? null
        : '売れる自分の物件がありません';
    case 'wolf_monopoly_levy':
      return wolfMonopolyLevyTargets(data, state, playerId).length > 0
        ? null
        : '追徴できる他人の独占都市がありません';
    case 'dwarf_branch_tour':
      return dwarfTourTargets(data, state, playerId).length > 0
        ? null
        : '視察できる自分の出店都市がありません';
    case 'rabbit_deadline':
      return rabbitDeadlinePlan(data, state, playerId).reason;
    case 'piper_settlement':
      return piperSettlementBlockReason(state, playerId);
    case 'underdog':
      return null;
    default:
      return null;
  }
}

/** Text for the hand row. Auto cards say so; blocked active cards give their own reason. */
export function cardHandNote(
  data: GameData,
  state: StateView,
  playerId: number,
  cardId: string,
  needsTarget: boolean,
): { text: string; warn: boolean } {
  if (isAutoCard(cardId)) return { text: '自動発動：条件を満たすと手札から消費', warn: false };
  const reason = cardUseBlockReason(data, state, playerId, cardId);
  if (reason) return { text: reason, warn: true };
  if (needsTarget) return { text: '使用後に対象を選びます', warn: false };
  return { text: '', warn: false };
}
