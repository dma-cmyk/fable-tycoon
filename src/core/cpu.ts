// CPU players, levels 1–3 (DESIGN §2.8).
//
// Every function here is deterministic: no Math.random, no clock. cpuDecide() returns an
// action that is legal for the current phase and acting player.

import type { Action, Effect, GameData, GameState, MoveOption, PlayerState } from './types';
import { nodeForCity } from './graph';
import { effectiveDistance, worldCityNodeIds } from './realm';
import { filterWarpTargets } from './warpRules';
import {
  annualIncome,
  characterPerk,
  currentPrice,
  incomeMultiplier,
  monopolises,
  netWorth,
  ownCount,
  ownedProperties,
  propertyAnnualIncome,
  purchasePrice,
  yearScale,
} from './economy';
import { handLimitFor } from './cards';
import { peekCityTarget } from './cityMods';
import { settlementsRemaining } from './years';
import { cpuSkillAction } from './skills';
import { PIPER_CONFISCATE_EVENT_ID, PIPER_DEAL_EVENT_ID } from './piperLines';
import { piperConfiscateCpuChoice } from './piper';
import { piperDealCpuChoice, piperMoveBias } from './piperCpu';
import { errandMoveBias } from './errand';
import {
  chooseBuyoutAction,
  chooseShowdownCardAction,
  chooseTakeoverTarget,
  leaderOf,
} from './showdown';
import {
  dwarfTourQuote,
  isKnownFinalMarch,
  piperSettlementBlockReason,
  pumpkinReliefQuote,
  rabbitDeadlinePlan,
  strawLiquidationCpuScore,
  strawLiquidationQuote,
  strawLiquidationTargets,
  wolfMonopolyLevyQuote,
  wolfMonopolyLevyTargets,
} from './cardRules';
import { destinationBonus } from './economy';

const CARD_VALUE: Readonly<Record<string, number>> = {
  shield: 100,
  golden_egg: 85,
  subsidy: 75,
  bailout: 70,
  piper_pass: 65,
  tariff: 60,
  takeover: 55,
  stop: 50,
  express3: 45,
  pegasus: 40,
  rocket: 80,
  express2: 35,
  carpet: 30,
  insider: 20,
  underdog: 90,
  // report 156 §3 note 1: 新札の捨て値（既存 CARD_VALUE と同じ尺度）
  red_hood_insurance: 65,
  mirror_objection: 80,
  pumpkin_relief: 45,
  straw_liquidation: 40,
  wolf_monopoly_levy: 55,
  dwarf_branch_tour: 55,
  rabbit_deadline: 35,
  piper_settlement: 60,
};

export function cpuDecide(data: GameData, state: GameState): Action {
  if (state.phase.t === 'game_over') return { t: 'ack' };
  const actor = state.current;
  const player = state.players[actor];
  if (!player) return { t: 'ack' };

  switch (state.phase.t) {
    case 'turn_start':
      return cpuSkillAction(data, state) ?? chooseCard(data, state, player) ?? { t: 'roll' };
    case 'skill_target':
      return cpuSkillAction(data, state) ?? { t: 'cancel' };
    case 'choose_dest':
      return { t: 'move', nodeId: chooseMove(data, state, player, state.phase.options) };
    case 'buy':
      return chooseBuyoutAction(data, state, player) ?? chooseBuy(data, state, player) ?? { t: 'end_buy' };
    case 'shop':
      return chooseShop(data, state, player);
    case 'event': {
      const eventId = state.phase.eventId;
      if (eventId === PIPER_DEAL_EVENT_ID) {
        return { t: 'choose', index: piperDealCpuChoice(data, state, player) };
      }
      if (eventId === PIPER_CONFISCATE_EVENT_ID) {
        return { t: 'choose', index: piperConfiscateCpuChoice(data, state, player) };
      }
      const event = data.events.find((e) => e.id === eventId);
      if (!event?.choices || event.choices.length === 0) return { t: 'choose', index: 0 };
      return { t: 'choose', index: chooseEventOption(data, state, player, event.choices) };
    }
    case 'card_target': {
      const cardId = state.phase.cardId;
      const options = state.phase.options;
      return { t: 'card_target', target: chooseCardTarget(data, state, player, cardId, options) };
    }
    case 'discard':
      return { t: 'discard', cardId: chooseDiscard(player) };
    case 'sell': {
      const owned = ownedProperties(data, state, player.id).sort((a, b) => {
        const pa = currentPrice(data, state, a.property.id);
        const pb = currentPrice(data, state, b.property.id);
        return pa !== pb ? pa - pb : a.property.id.localeCompare(b.property.id);
      });
      if (owned.length === 0) return { t: 'ack' };
      return { t: 'sell', propertyId: owned[0].property.id };
    }
    case 'year_end':
      return { t: 'ack' };
    default:
      return { t: 'ack' };
  }
}

// ---------------------------------------------------------------- shop

function chooseShop(data: GameData, state: GameState, player: PlayerState): Action {
  const phase = state.phase;
  if (phase.t !== 'shop') return { t: 'end_shop' };
  const limit = handLimitFor(characterPerk(data, state, player.id));
  if (player.cards.length >= limit) return { t: 'end_shop' };
  const reserve = player.cash * 0.3;
  const affordable = (cardId: string): boolean => {
    if (!phase.stock.includes(cardId)) return false;
    const card = data.cards.find((c) => c.id === cardId);
    if (!card) return false;
    const price = card.price * yearScale(state);
    return player.cash >= price && player.cash - price >= reserve;
  };
  const distance = distanceToDestination(data, state, player);

  if (distance > 30) {
    if (affordable('express3')) return { t: 'buy_card', cardId: 'express3' };
    if (affordable('express2')) return { t: 'buy_card', cardId: 'express2' };
  }
  if (state.piper.holder === player.id) {
    for (const cardId of ['piper_pass', 'stop', 'takeover']) {
      if (affordable(cardId)) return { t: 'buy_card', cardId };
    }
  }
  if (player.cpuLevel >= 2) {
    const scale = yearScale(state);
    // 赤ずきんの赤字保険: 保険・弁護士なし、現金 40S 以下、既知の最終年度 3 月でない。1 枚まで。
    if (
      !player.cards.includes('red_hood_insurance') &&
      !player.cards.includes('shield') &&
      player.cash <= 40 * scale &&
      !isKnownFinalMarch(state) &&
      affordable('red_hood_insurance')
    ) {
      return { t: 'buy_card', cardId: 'red_hood_insurance' };
    }
    // 魔法の鏡: 鏡・弁護士なし、独占保有または現金 500S 以上、次の相手の行動機会がある。
    if (
      !player.cards.includes('mirror_objection') &&
      !player.cards.includes('shield') &&
      hasOpponentActionBeforeNextTurn(state) &&
      (ownsAnyMonopoly(data, state, player.id) || player.cash >= 500 * scale) &&
      affordable('mirror_objection')
    ) {
      return { t: 'buy_card', cardId: 'mirror_objection' };
    }
    // オオカミの独占追徴: 首位の独占に T ≥ 26S が見込める。
    if (!player.cards.includes('wolf_monopoly_levy') && bestWolfLevy(data, state, player, 26 * scale) && affordable('wolf_monopoly_levy')) {
      return { t: 'buy_card', cardId: 'wolf_monopoly_levy' };
    }
    // 小人の支店視察: 独占を完成でき、1 期の増収 ≥ 22S。
    if (!player.cards.includes('dwarf_branch_tour') && bestDwarfTour(data, state, player) && affordable('dwarf_branch_tour')) {
      return { t: 'buy_card', cardId: 'dwarf_branch_tour' };
    }
    // 笛吹きの手切れ金: Lv1 に憑かれ、見込損失 ≥ 55S。
    if (
      !player.cards.includes('piper_settlement') &&
      !player.cards.includes('piper_pass') &&
      !piperSettlementBlockReason(state, player.id) &&
      !opponentWithin(data, state, player, 7) &&
      piperSettlementValue(data, state, player) >= 55 * scale &&
      affordable('piper_settlement')
    ) {
      return { t: 'buy_card', cardId: 'piper_settlement' };
    }
  }
  return { t: 'end_shop' };
}

function distanceToDestination(data: GameData, state: GameState, player: PlayerState): number {
  const destNode = nodeForCity(data, state.destination);
  return destNode ? effectiveDistance(data, player.nodeId, destNode) : 0;
}

// ---------------------------------------------------------------- 23-card heuristics

/**
 * Remaining normal turns for the CPU value estimate (report 156 §3 note 1): months until the
 * known final settlement minus known skipped turns, never negative. Unlimited games plan 24.
 */
function remainingNormalTurns(state: GameState, player: PlayerState): number {
  const finalYear = state.config.years > 0 ? state.finalYear ?? state.config.years : null;
  const months =
    finalYear === null ? 24 : Math.max(0, (finalYear - state.year) * 12 + (3 - state.month));
  return Math.max(0, months - player.skipTurns);
}

/** Any other player within `steps` board steps (for 手切れ金's "next pass-by" check). */
function opponentWithin(
  data: GameData,
  state: GameState,
  player: PlayerState,
  steps: number,
): boolean {
  return state.players.some(
    (other) =>
      other.id !== player.id && effectiveDistance(data, player.nodeId, other.nodeId) <= steps,
  );
}

/** False only when the next action is certainly the settlement (last seat, known final March). */
function hasOpponentActionBeforeNextTurn(state: GameState): boolean {
  if (state.players.length < 2) return false;
  if (isKnownFinalMarch(state) && state.current === state.players.length - 1) return false;
  return true;
}

function ownsAnyMonopoly(data: GameData, state: GameState, playerId: number): boolean {
  return data.cities.some(
    (city) => city.properties.length > 0 && monopolises(data, state, playerId, city.id),
  );
}

function piperSettlementValue(data: GameData, state: GameState, player: PlayerState): number {
  const turns = Math.min(2, Math.max(0, remainingNormalTurns(state, player)));
  return turns * 0.045 * Math.max(0, netWorth(data, state, player.id));
}

function shouldSettlePiper(data: GameData, state: GameState, player: PlayerState): boolean {
  if (player.cards.includes('piper_pass')) return false;
  if (piperSettlementBlockReason(state, player.id)) return false;
  if (opponentWithin(data, state, player, 7)) return false;
  return piperSettlementValue(data, state, player) >= 24 * yearScale(state);
}

interface WolfPick {
  target: string;
  levy: number;
}

/** Leader's monopoly city with the largest levy (CPU report: no leader target, no play). */
function bestWolfLevy(
  data: GameData,
  state: GameState,
  player: PlayerState,
  minLevy: number,
): WolfPick | null {
  const leader = leaderOf(data, state);
  let best: WolfPick | null = null;
  for (const target of wolfMonopolyLevyTargets(data, state, player.id)) {
    const quote = wolfMonopolyLevyQuote(data, state, player.id, target.slice(2));
    if (!quote || quote.ownerId !== leader || quote.levy < minLevy) continue;
    if (!best || quote.levy > best.levy || (quote.levy === best.levy && target < best.target)) {
      best = { target, levy: quote.levy };
    }
  }
  return best;
}

interface StrawPick {
  target: string;
  gross: number;
  net: number;
}

/** cash < 20S, gross ≥ 25S, and gross ≥ 2×holdValue; maximise the gain. */
function bestStrawLiquidation(
  data: GameData,
  state: GameState,
  player: PlayerState,
): StrawPick | null {
  const scale = yearScale(state);
  if (player.cash >= 20 * scale) return null;
  let best: StrawPick | null = null;
  for (const target of strawLiquidationTargets(data, state, player.id)) {
    const quote = strawLiquidationQuote(data, state, player.id, target.slice(2));
    if (!quote || quote.gross < 25 * scale) continue;
    const { holdValue, net } = strawLiquidationCpuScore(data, state, player.id, quote);
    if (quote.gross < 2 * holdValue) continue;
    if (!best || net > best.net || (net === best.net && target < best.target)) {
      best = { target, gross: quote.gross, net };
    }
  }
  return best;
}

interface DwarfPick {
  target: string;
  gain: number;
}

/** Completes a monopoly this visit, respects the cash reserve, and does not wreck the race. */
function bestDwarfTour(data: GameData, state: GameState, player: PlayerState): DwarfPick | null {
  const currentDistance = distanceToDestination(data, state, player);
  const reserveRate = player.cpuLevel >= 3 ? 0.1 : 0.3;
  const reserve = player.cash * reserveRate;
  const minGain = 22 * yearScale(state);
  let best: DwarfPick | null = null;
  for (const city of data.cities) {
    const quote = dwarfTourQuote(data, state, player.id, city.id, 0);
    if (!quote || !quote.completesMonopoly) continue;
    if (player.cash - quote.emptyTotal < reserve) continue;
    if (Number.isFinite(currentDistance) && quote.stepsToDestination > currentDistance + 4) continue;
    if (quote.monopolyGain < minGain) continue;
    const target = `c:${city.id}`;
    if (!best || quote.monopolyGain > best.gain || (quote.monopolyGain === best.gain && target < best.target)) {
      best = { target, gain: quote.monopolyGain };
    }
  }
  return best;
}

function shouldUseRabbitDeadline(data: GameData, state: GameState, player: PlayerState): boolean {
  const plan = rabbitDeadlinePlan(data, state, player.id);
  if (!plan.legal || plan.selfDistance < 16) return false;
  if (plan.nearestOpponent === null || plan.nearestOpponent > 5) return false;
  const destNode = nodeForCity(data, state.destination);
  if (!destNode) return false;
  let nearest: PlayerState | null = null;
  let nearestDistance = Infinity;
  for (const other of state.players) {
    if (other.id === player.id || other.skipTurns > 0) continue;
    const d = effectiveDistance(data, other.nodeId, destNode);
    if (d < nearestDistance || (d === nearestDistance && nearest !== null && other.id < nearest.id)) {
      nearest = other;
      nearestDistance = d;
    }
  }
  if (!nearest) return false;
  const raceBonus = destinationBonus(state, state.destinationStartDistance ?? 20);
  return nearest.id === leaderOf(data, state) || netWorth(data, state, nearest.id) >= raceBonus / 2;
}

// ---------------------------------------------------------------- cards

function chooseCard(data: GameData, state: GameState, player: PlayerState): Action | null {
  const level = player.cpuLevel;
  if (level === 1) return null;
  const hand = new Set(player.cards);
  const others = state.players.filter((p) => p.id !== player.id);
  const scale = yearScale(state);

  if (player.cash < 0 && hand.has('bailout')) return { t: 'use_card', cardId: 'bailout' };
  const showdownCard = chooseShowdownCardAction(data, state, player);
  if (showdownCard) return showdownCard;
  if (hand.has('golden_egg') && annualIncome(data, state, player.id) >= 25) {
    return { t: 'use_card', cardId: 'golden_egg' };
  }
  if (hand.has('subsidy')) return { t: 'use_card', cardId: 'subsidy' };

  if (hand.has('pumpkin_relief')) {
    const quote = pumpkinReliefQuote(data, state, player.id);
    if (quote.amount >= 12 * scale || (player.cash < 0 && player.cash + quote.amount >= 0)) {
      return { t: 'use_card', cardId: 'pumpkin_relief' };
    }
  }
  if (hand.has('straw_liquidation') && bestStrawLiquidation(data, state, player)) {
    return { t: 'use_card', cardId: 'straw_liquidation' };
  }
  if (hand.has('piper_settlement') && shouldSettlePiper(data, state, player)) {
    return { t: 'use_card', cardId: 'piper_settlement' };
  }

  const othersCash = others.reduce((sum, p) => sum + Math.max(0, p.cash), 0);
  if (hand.has('tariff') && othersCash >= 40) return { t: 'use_card', cardId: 'tariff' };
  if (hand.has('piper_pass') && state.piper.holder === player.id && others.length > 0) {
    return { t: 'use_card', cardId: 'piper_pass' };
  }
  if (hand.has('wolf_monopoly_levy') && bestWolfLevy(data, state, player, 18 * scale)) {
    return { t: 'use_card', cardId: 'wolf_monopoly_levy' };
  }
  if (hand.has('rabbit_deadline') && shouldUseRabbitDeadline(data, state, player)) {
    return { t: 'use_card', cardId: 'rabbit_deadline' };
  }

  const destNode = nodeForCity(data, state.destination);
  const currentDistance = destNode ? effectiveDistance(data, player.nodeId, destNode) : 0;
  if (hand.has('rocket') && currentDistance > 20 && destNode) {
    // 目的地の直前には降りられないので、実際に近づける都市があるか確かめる。
    const rocketTargets = filterWarpTargets(data, state, worldCityNodeIds(data));
    const bestRocket = rocketTargets.reduce(
      (best, node) => Math.min(best, effectiveDistance(data, node, destNode)),
      currentDistance,
    );
    if (bestRocket + 4 < currentDistance) return { t: 'use_card', cardId: 'rocket' };
  }
  if (currentDistance > 30) {
    if (hand.has('express3')) return { t: 'use_card', cardId: 'express3' };
    if (hand.has('express2')) return { t: 'use_card', cardId: 'express2' };
  }

  if (hand.has('pegasus') && destNode) {
    const airports = data.cities
      .filter((c) => c.realm === undefined && c.airport)
      .map((c) => nodeForCity(data, c.id))
      .filter((node): node is string => node !== null);
    let best = currentDistance;
    for (const node of filterWarpTargets(data, state, airports)) {
      best = Math.min(best, effectiveDistance(data, node, destNode));
    }
    if (best + 4 < currentDistance) return { t: 'use_card', cardId: 'pegasus' };
  }
  if (hand.has('dwarf_branch_tour') && bestDwarfTour(data, state, player)) {
    return { t: 'use_card', cardId: 'dwarf_branch_tour' };
  }
  if (hand.has('carpet')) return { t: 'use_card', cardId: 'carpet' };
  if (hand.has('insider') && currentDistance > 26) return { t: 'use_card', cardId: 'insider' };
  return null;
}

// ---------------------------------------------------------------- movement

function chooseMove(
  data: GameData,
  state: GameState,
  player: PlayerState,
  options: MoveOption[],
): string {
  const destNode = nodeForCity(data, state.destination);
  interface Scored {
    option: MoveOption;
    score: number;
  }
  const scored: Scored[] = options.map((option) => {
    let score = destNode ? effectiveDistance(data, option.nodeId, destNode) : 0;
    if (!Number.isFinite(score)) score = 9999;
    // Lv1 は取り立て屋を気にしない（DESIGN §2.8）。Lv2/Lv3 だけ押し付け・回避を狙う。
    if (player.cpuLevel >= 2) score += piperMoveBias(data, state, player, option);
    // 寄り道依頼は目的地までの距離と報酬を天秤にかける（Lv2/Lv3 のみ）。
    if (player.cpuLevel >= 2) score += errandMoveBias(data, state, player, option);
    return { option, score };
  });
  scored.sort((a, b) => {
    if (a.score !== b.score) return a.score - b.score;
    return a.option.nodeId < b.option.nodeId ? -1 : a.option.nodeId > b.option.nodeId ? 1 : 0;
  });
  return scored[0].option.nodeId;
}

// ---------------------------------------------------------------- buying

function chooseBuy(data: GameData, state: GameState, player: PlayerState): Action | null {
  const phase = state.phase;
  if (phase.t !== 'buy') return null;
  const city = data.cities.find((c) => c.id === phase.cityId);
  if (!city) return null;
  const available = city.properties.filter(
    (p) => state.owner[p.id] === undefined && player.cash >= purchasePrice(data, state, player.id, p.id),
  );
  if (available.length === 0) return null;

  if (player.cpuLevel === 1) {
    const pick = available.find(
      (p) => player.cash - purchasePrice(data, state, player.id, p.id) >= 20,
    );
    return pick ? { t: 'buy', propertyId: pick.id } : null;
  }

  const currentOwned = ownCount(data, state, player.id, city.id);
  const completingMonopoly =
    player.cpuLevel >= 3 && currentOwned === city.properties.length - 1;
  const reserve =
    player.cpuLevel >= 3
      ? player.cash * (completingMonopoly ? 0.1 : 0.3)
      : player.cash * 0.3;
  const remainingSettlements = settlementsRemaining(state);
  const sorted = available.slice().sort((a, b) => {
    const score = (p: typeof a): number => {
      const cost = purchasePrice(data, state, player.id, p.id);
      const multiplier = incomeMultiplier(data, state, player.id, p.industry);
      const ownedInCity = city.properties.filter(
        (q) => q.id !== p.id && state.owner[q.id] === player.id,
      );
      const completesMonopoly = ownedInCity.length === city.properties.length - 1;
      let marginalIncome = ((p.price * p.yieldPct) / 100) * multiplier * (completesMonopoly ? 2 : 1);
      if (completesMonopoly) {
        for (const other of ownedInCity) {
          marginalIncome += propertyAnnualIncome(data, state, player.id, other, city.id);
        }
      }
      return (marginalIncome * remainingSettlements) / Math.max(1, cost);
    };
    const sa = score(a);
    const sb = score(b);
    return sa !== sb ? sb - sa : a.id.localeCompare(b.id);
  });
  for (const property of sorted) {
    const cost = purchasePrice(data, state, player.id, property.id);
    if (player.cash - cost >= reserve) return { t: 'buy', propertyId: property.id };
  }
  return null;
}

// ---------------------------------------------------------------- events

function chooseEventOption(
  data: GameData,
  state: GameState,
  player: PlayerState,
  choices: NonNullable<GameData['events'][number]['choices']>,
): number {
  if (player.cpuLevel === 1) return 0;
  let best = 0;
  let bestWeight = -Infinity;
  let bestExpectation = -Infinity;
  for (let i = 0; i < choices.length; i += 1) {
    const choice = choices[i];
    const weight = choice.cpuWeight ?? 1;
    // Lv3 uses expected value only as a tie-break: tuned cpuWeight reflects narrative/fun
    // balance and pure effect-EV proved too willing to take cash-losing gambles.
    const expectation =
      player.cpuLevel >= 3 ? effectListValue(data, state, player.id, choice.effects) : 0;
    if (weight > bestWeight || (weight === bestWeight && expectation > bestExpectation)) {
      bestWeight = weight;
      bestExpectation = expectation;
      best = i;
    }
  }
  return best;
}

function effectListValue(data: GameData, state: GameState, actor: number, effects: Effect[]): number {
  return effects.reduce((sum, effect) => sum + effectValue(data, state, actor, effect), 0);
}

function effectValue(data: GameData, state: GameState, actor: number, effect: Effect): number {
  const player = state.players[actor];
  const actorOwned = ownedProperties(data, state, actor);
  switch (effect.op) {
    case 'cash': {
      const amount = effect.amount * (effect.scale === false ? 1 : yearScale(state));
      if (effect.who === 'self') return amount;
      if (effect.who === 'all') return amount;
      if (effect.who === 'others') return amount < 0 ? -amount * 0.5 : amount * 0.1;
      return amount * 0.2;
    }
    case 'cash_pct': {
      const amount = Math.max(0, player.cash) * (effect.pct / 100);
      if (effect.who === 'self') return amount;
      if (effect.who === 'all') return amount;
      if (effect.who === 'others') return effect.pct < 0 ? -amount * 0.5 : amount * 0.1;
      return amount * 0.2;
    }
    case 'per_property': {
      if (effect.who === 'self' || effect.who === 'all') {
        const count = actorOwned.filter(
          (ref) => effect.industry === 'any' || ref.property.industry === effect.industry,
        ).length;
        return effect.perProperty * (effect.scale === false ? 1 : yearScale(state)) * count;
      }
      return 0;
    }
    case 'industry_mod':
      return actorOwned
        .filter((ref) => ref.property.industry === effect.industry)
        .reduce((sum, ref) => sum + (ref.property.price * ref.property.yieldPct) / 100, 0) *
        (effect.mult - 1) *
        Math.max(1, effect.years);
    case 'price_mod':
      return actorOwned
        .filter((ref) => ref.property.industry === effect.industry)
        .reduce((sum, ref) => sum + currentPrice(data, state, ref.property.id), 0) *
        (effect.mult - 1);
    case 'sell': {
      const owned = actorOwned
        .filter((ref) => effect.industry === 'any' || ref.property.industry === effect.industry)
        .sort((a, b) => currentPrice(data, state, a.property.id) - currentPrice(data, state, b.property.id))
        .slice(0, Math.max(0, effect.count));
      const loss = owned.reduce((sum, ref) => sum + currentPrice(data, state, ref.property.id) * 0.7, 0);
      return effect.who === 'self' ? -loss : effect.who === 'all' ? -loss : loss * 0.2;
    }
    case 'card':
      return 35 * (effect.count ?? 1);
    case 'move':
      return 15;
    case 'skip':
      return effect.who === 'self' ? -60 * effect.turns : 15 * effect.turns;
    case 'piper':
      return effect.to === 'self' ? -70 : 20;
    case 'city_mod': {
      const cityId = peekCityTarget(data, state, effect.city, actor);
      if (!cityId) return (effect.mult - 1) * 10;
      const owned = actorOwned.filter((ref) => ref.cityId === cityId);
      const income = owned.reduce((sum, ref) => sum + (ref.property.price * ref.property.yieldPct) / 100, 0);
      const asset = owned.reduce((sum, ref) => sum + currentPrice(data, state, ref.property.id), 0);
      return (effect.mult - 1) * (income * Math.max(1, effect.years) + asset * 0.5);
    }
    case 'gamble':
      return (
        effect.chance * effectListValue(data, state, actor, effect.win) +
        (1 - effect.chance) * effectListValue(data, state, actor, effect.lose)
      );
    case 'set_flag':
      return 0;
    default:
      return 0;
  }
}

// ---------------------------------------------------------------- targets / discard

function chooseCardTarget(
  data: GameData,
  state: GameState,
  player: PlayerState,
  cardId: string,
  options: string[],
): string {
  if (options.length === 0) return '';
  const level = player.cpuLevel;

  switch (cardId) {
    case 'stop': {
      return options.slice().sort((a, b) => {
        const pa = state.players[Number(a)];
        const pb = state.players[Number(b)];
        const wa = pa ? netWorth(data, state, pa.id) : -Infinity;
        const wb = pb ? netWorth(data, state, pb.id) : -Infinity;
        return wa !== wb ? wb - wa : a.localeCompare(b);
      })[0];
    }
    case 'piper_pass': {
      if (level === 1) return options[0];
      return options.slice().sort((a, b) => {
        const pa = state.players[Number(a)];
        const pb = state.players[Number(b)];
        const wa = pa ? netWorth(data, state, pa.id) : -Infinity;
        const wb = pb ? netWorth(data, state, pb.id) : -Infinity;
        return wa !== wb ? wb - wa : a.localeCompare(b);
      })[0];
    }
    case 'takeover': {
      if (level === 1) return options[0];
      return chooseTakeoverTarget(data, state, player, options) ?? options[0];
    }
    case 'straw_liquidation': {
      let best: string | null = null;
      let bestScore = Number.NEGATIVE_INFINITY;
      for (const option of options) {
        if (!option.startsWith('p:')) continue;
        const quote = strawLiquidationQuote(data, state, player.id, option.slice(2));
        if (!quote) continue;
        const { net } = strawLiquidationCpuScore(data, state, player.id, quote);
        if (net > bestScore || (net === bestScore && best !== null && option < best)) {
          best = option;
          bestScore = net;
        }
      }
      return best ?? options[0];
    }
    case 'wolf_monopoly_levy': {
      const leader = leaderOf(data, state);
      let best: string | null = null;
      let bestLevy = Number.NEGATIVE_INFINITY;
      let bestAny: string | null = null;
      let bestAnyLevy = Number.NEGATIVE_INFINITY;
      for (const option of options) {
        if (!option.startsWith('c:')) continue;
        const quote = wolfMonopolyLevyQuote(data, state, player.id, option.slice(2));
        if (!quote) continue;
        if (quote.levy > bestAnyLevy || (quote.levy === bestAnyLevy && bestAny !== null && option < bestAny)) {
          bestAny = option;
          bestAnyLevy = quote.levy;
        }
        if (quote.ownerId !== leader) continue;
        if (quote.levy > bestLevy || (quote.levy === bestLevy && best !== null && option < best)) {
          best = option;
          bestLevy = quote.levy;
        }
      }
      return best ?? bestAny ?? options[0];
    }
    case 'dwarf_branch_tour': {
      let best: string | null = null;
      let bestGain = Number.NEGATIVE_INFINITY;
      for (const option of options) {
        if (!option.startsWith('c:')) continue;
        const quote = dwarfTourQuote(data, state, player.id, option.slice(2), 0);
        if (!quote) continue;
        if (quote.monopolyGain > bestGain || (quote.monopolyGain === bestGain && best !== null && option < best)) {
          best = option;
          bestGain = quote.monopolyGain;
        }
      }
      return best ?? options[0];
    }
    case 'portal': {
      const destNode = nodeForCity(data, state.destination);
      if (!destNode) return options[0];
      return options.slice().sort((a, b) => {
        const da = effectiveDistance(data, a, destNode);
        const db = effectiveDistance(data, b, destNode);
        return da !== db ? da - db : a.localeCompare(b);
      })[0];
    }
    case 'rocket': {
      const destNode = nodeForCity(data, state.destination);
      if (!destNode) return options[0];
      const scored = options.map((node) => ({
        node,
        score: node.startsWith('r:') ? 9999 : effectiveDistance(data, node, destNode),
      }));
      scored.sort((a, b) => (a.score !== b.score ? a.score - b.score : a.node.localeCompare(b.node)));
      return scored[0].node;
    }
    case 'pegasus':
    case 'carpet': {
      const destNode = nodeForCity(data, state.destination);
      if (!destNode) return options[0];
      return options.slice().sort((a, b) => {
        const da = effectiveDistance(data, a, destNode);
        const db = effectiveDistance(data, b, destNode);
        return da !== db ? da - db : a.localeCompare(b);
      })[0];
    }
    default:
      return options[0];
  }
}

function chooseDiscard(player: PlayerState): string {
  let worst = player.cards[0];
  let worstValue = CARD_VALUE[worst] ?? 50;
  for (const cardId of player.cards.slice(1)) {
    const value = CARD_VALUE[cardId] ?? 50;
    if (value < worstValue) {
      worst = cardId;
      worstValue = value;
    }
  }
  return worst;
}