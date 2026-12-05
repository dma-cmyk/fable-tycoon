// Authoritative, deterministic rules engine.
//
// Public API (DESIGN §3):
//   createGame, step, actorOf, cpuDecide, netWorth, currentPrice, annualIncome, distance,
//   sanitizeState, EngineError.
//
// `step` clones the input state, validates that the caller owns the acting seat and that the
// action is legal for the current phase, then returns the new state plus presentation fx.

import type {
  Action,
  GameConfig,
  GameData,
  GameState,
  Fx,
  MoveOption,
  PlayerState,
  PublicState,
  StateView,
  StepResult,
  YearReport,
} from './types';
export type { PublicState, StateView };
import { nextRandom, pickOne, randInt, weightedPick } from './rng';
import { formatOku } from './formatMoney';
import {
  getGraph,
  isPortOrAdjacentSea,
  nodeForCity,
  reachableInExactly,
  shortestDistance,
} from './graph';
import {
  annualIncome,
  characterPerk,
  currentPrice,
  destinationBonus,
  findProperty,
  monopolises,
  netWorth,
  ownedProperties,
  purchasePrice,
  satiricalHeadline,
  sellPrice,
  STARTING_CASH,
  validateBoardCities,
  yearScale,
} from './economy';
import {
  CARD_TARGETS,
  consumeShield,
  drawCards,
  handLimitFor,
  isCardId,
  removeCard,
} from './cards';
import {
  cardUseBlockReason,
  dwarfTourQuote,
  dwarfTourTargets,
  isAutoCard,
  piperSettlementBlockReason,
  piperSettlementCost,
  pumpkinReliefQuote,
  rabbitCandidateWeight,
  rabbitDeadlinePlan,
  strawLiquidationQuote,
  strawLiquidationTargets,
  wolfMonopolyLevyQuote,
  wolfMonopolyLevyTargets,
} from './cardRules';
import { NARRATION } from '../audio/narration';
import {
  applyEffects,
  emitEventOpening,
  markEventUsed,
  pickEvent,
  pickMonthlyEvent,
} from './events';
import { tickCityMods } from './cityMods';
import { beginSkill, canUseSkill, fireSkill } from './skills';
import {
  applyPiperConfiscationDeal,
  applyPiperDeal,
  applyPiperSpecial,
  assignPiperToFarthest,
  runPiperMonthStart,
  runPiperTurnStart,
  transferPiper,
} from './piper';
import { PIPER_CONFISCATE_EVENT_ID, PIPER_DEAL_EVENT_ID } from './piperLines';
import { isPiperSpecialEventId } from './piperSpecials';
import {
  applyBuyout,
  checkBuyout,
  destinationBonusMultiplier,
  finalYearBlueMultiplier,
  finalYearFx,
  finalYearRules,
  grantUnderdogCard,
  playUnderdogCard,
} from './showdown';
import { claimErrand, drawErrand, maybeRedrawErrand } from './errand';
import {
  REALMS,
  effectiveDistance,
  nodeRealm,
  portalNodeIds,
  randomWorldCityNodeId,
  realmEntryNodeId,
  worldCityNodeIds,
} from './realm';
import { sayCharacterLine, sayTurnLine } from './speech';
import { captureYearFacts, ensureYearFacts, markMonopolyIfComplete, resetYearFacts, setPlayerNode } from './yearFacts';
import { choiceMadeSpeech, eventResultSpeech } from './eventSpeech';
import { cpuDecide as decideCpu } from './cpu';
import { filterWarpTargets, stepsAfterWarp } from './warpRules';

export { ALLOWED_YEARS, UNLIMITED_YEARS } from './years';
import { ALLOWED_YEARS, endGameFinalYear, isUnlimitedYears, plannedFinalYear, yearsLabel } from './years';

export class EngineError extends Error {
  readonly code: string;

  constructor(code: string, message?: string) {
    super(message ?? code);
    this.name = 'EngineError';
    this.code = code;
  }
}

export { annualIncome, currentPrice, netWorth };

/** Shortest-board-distance API (DESIGN §3). */
export function distance(data: GameData, fromNodeId: string, toNodeId: string): number {
  return effectiveDistance(data, fromNodeId, toNodeId);
}

export function actorOf(state: StateView): number | null {
  if (state.phase.t === 'game_over') return null;
  return state.current;
}

export function cpuDecide(data: GameData, state: GameState): Action {
  return decideCpu(data, state);
}

export function sanitizeState(state: GameState): PublicState {
  const clone = structuredClone(state);
  Reflect.deleteProperty(clone, 'rng');
  Reflect.deleteProperty(clone.config, 'seed');
  return clone;
}

/** Re-seeds the authoritative state without ever storing the seed in config. */
export function withSeed(state: GameState, seed: number): GameState {
  const next = structuredClone(state);
  next.rng = seed >>> 0;
  Reflect.deleteProperty(next.config, 'seed');
  return next;
}

// ---------------------------------------------------------------- creation

/**
 * CPU専用「特別号」の初期条件。ローカルの特別号ファクトリだけが渡す。
 * ここで差し替えるのは開始駅・初期現金・初期手札だけで、ルール・乱数消費・抽選順は通常と同じ。
 */
export interface GameSetupOverrides {
  startCityId: string;
  startingCash: number[];
  startingCards: string[][];
}

export function createGame(data: GameData, config: GameConfig): StepResult {
  return buildGame(data, config, null);
}

/** 特別号専用の入口。通常の createGame はこの関数を overrides = null で呼ぶだけ。 */
export function createGameWithSetup(data: GameData, config: GameConfig, setup: GameSetupOverrides): StepResult {
  return buildGame(data, config, setup);
}

function buildGame(data: GameData, config: GameConfig, setup: GameSetupOverrides | null): StepResult {
  validateConfig(data, config);
  const players = config.players;
  const rngSeed = (config.seed ?? 1) >>> 0;

  const missingCities = validateBoardCities(data);
  if (missingCities.length > 0) {
    throw new EngineError('illegal', `board is missing city nodes: ${missingCities.join(', ')}`);
  }
  if (data.cities.length === 0) throw new EngineError('illegal', 'GameData has no cities');

  const tier1 = data.cities.filter(
    (c) => c.realm === undefined && c.tier === 1 && nodeForCity(data, c.id) !== null,
  );
  const worldCities = data.cities.filter(
    (c) => c.realm === undefined && nodeForCity(data, c.id) !== null,
  );
  if (worldCities.length === 0) throw new EngineError('illegal', 'no world cities');
  const startCity = setup
    ? (data.cities.find((c) => c.id === setup.startCityId) ?? pickOne({ rng: rngSeed }, tier1.length > 0 ? tier1 : worldCities))
    : pickOne({ rng: rngSeed }, tier1.length > 0 ? tier1 : worldCities);
  const startNode = nodeForCity(data, startCity.id) ?? '';
  if (!startNode) throw new EngineError('illegal', 'no usable start city');

  const playerStates: PlayerState[] = players.map((setupPlayer, id) => ({
    id,
    name: setupPlayer.name,
    characterId: setupPlayer.characterId,
    isCpu: setupPlayer.isCpu,
    cpuLevel: setupPlayer.cpuLevel ?? 1,
    cash: setup?.startingCash[id] ?? STARTING_CASH,
    nodeId: startNode,
    prevNodeId: null,
    cards: setup?.startingCards[id] ? [...setup.startingCards[id]] : [],
    skipTurns: 0,
    goals: 0,
  }));

  const storedConfig = structuredClone(config);
  Reflect.deleteProperty(storedConfig, 'seed');
  const state: GameState = {
    version: 1,
    rng: rngSeed,
    config: storedConfig,
    year: 1,
    month: 4,
    round: 0,
    current: 0,
    phase: { t: 'turn_start' },
    players: playerStates,
    owner: {},
    priceMod: {},
    industryMods: [],
    destination: startCity.id,
    destinationStartDistance: 0,
    piper: { holder: null, level: 1, heldTurns: 0 },
    usedOnceEvents: [],
    activeEventId: null,
    assetHistory: [],
    cashHistory: [],
    cityMods: [],
  };

  const fx: Fx[] = [];
  fx.push({ t: 'month', year: 1, month: 4 });
  chooseDestination(data, state, fx, startNode, { kind: 'range' });
  // 最初の依頼は目的地の直後に引く。ただし月替わりイベントの抽選より後で、
  // 既存の乱数列（イベントの発生・内容）を動かさない。
  const eventStarted = maybeStartMonthlyEvent(data, state, fx);
  drawErrand(data, state, fx);
  if (!eventStarted) beginTurn(data, state, fx);
  // 全初期条件（開始イベントの効果を含む）が適用された後の総資産を年度の基準にする。
  resetYearFacts(data, state);
  return { state, fx };
}

function validateConfig(data: GameData, config: GameConfig): void {
  const allowedYears: readonly number[] = ALLOWED_YEARS;
  if (!Number.isInteger(config.years) || !allowedYears.includes(config.years)) {
    throw new EngineError(
      'illegal',
      `years must be one of ${ALLOWED_YEARS.map((value) => yearsLabel(value)).join(', ')}`,
    );
  }
  if (!Array.isArray(config.players) || config.players.length < 1 || config.players.length > 4) {
    throw new EngineError('illegal', 'players must contain 1..4 entries');
  }
  const seen = new Set<string>();
  for (const setup of config.players) {
    const character = data.characters.find((c) => c.id === setup.characterId);
    if (!character) throw new EngineError('illegal', `unknown character: ${setup.characterId}`);
    if (seen.has(setup.characterId)) {
      throw new EngineError('illegal', `character already taken: ${setup.characterId}`);
    }
    seen.add(setup.characterId);
    if (setup.isCpu && ![1, 2, 3].includes(setup.cpuLevel ?? 1)) {
      throw new EngineError('illegal', 'cpuLevel must be 1, 2 or 3');
    }
  }
}

/** Picks and announces a new destination. Mutates the (cloned) state and rng. */
type DestinationMode = { kind: 'range' } | { kind: 'nearest'; minDistance: number };

/**
 * Initial goals are 18–36 steps away; tiny maps widen upward, then use farthest.
 * Sol's playtest drew a 47-step goal and the race stopped feeling like a race; the band keeps
 * the 95th percentile at ~36 while staying long enough for 5–8 goals per 3-year game.
 */
const DESTINATION_RANGE_MIN = 20;
const DESTINATION_RANGE_MAX = 36;
const DESTINATION_FLOOR = 18;
/** Below this, a goal is a stroll; above it, the pull toward the blue/yellow squares wins. */
const DESTINATION_SWEET_MIN = 24;
const DESTINATION_SWEET_MAX = 32;

/** Picks and announces a new destination. Mutates the (cloned) state and rng. */
function chooseDestination(
  data: GameData,
  state: GameState,
  fx: Fx[],
  fromNodeId: string,
  mode: DestinationMode,
): void {
  const usable = data.cities.filter((c) => c.realm === undefined && nodeForCity(data, c.id) !== null);
  if (usable.length === 0) throw new EngineError('illegal', 'no cities with board nodes');

  interface Candidate {
    cityId: string;
    nodeId: string;
    dist: number;
    tier: 1 | 2 | 3;
  }
  const candidates: Candidate[] = usable
    .map((c) => {
      const nodeId = nodeForCity(data, c.id) as string;
      return {
        cityId: c.id,
        nodeId,
        dist: effectiveDistance(data, fromNodeId, nodeId),
        tier: c.tier,
      };
    })
    .filter((c) => Number.isFinite(c.dist));

  if (candidates.length === 0) throw new EngineError('illegal', 'no reachable destination city');

  // 寄り道依頼の駅を目的地にしない（同じ駅で 2 つの報酬が重なるのを避ける）。
  const withoutErrand = candidates.filter((c) => c.cityId !== state.errand?.cityId);
  const destinationPool = withoutErrand.length > 0 ? withoutErrand : candidates;

  let pool: Candidate[];
  let chosen: Candidate;
  if (mode.kind === 'nearest') {
    const eligible = destinationPool.filter((c) => c.dist >= mode.minDistance);
    pool = eligible.length > 0 ? eligible : farthest(destinationPool);
    chosen = pool.slice().sort((a, b) => (a.dist !== b.dist ? a.dist - b.dist : a.cityId.localeCompare(b.cityId)))[0];
  } else {
    let lo = DESTINATION_RANGE_MIN;
    let hi = DESTINATION_RANGE_MAX;
    pool = [];
    for (let widen = 0; widen < 24 && pool.length === 0; widen += 1) {
      pool = destinationPool.filter((c) => c.dist >= lo && c.dist <= hi);
      lo = Math.max(DESTINATION_FLOOR, lo - 10);
      hi += 10;
    }
    if (pool.length === 0) pool = farthest(destinationPool);
    chosen =
      weightedPick(
        state,
        pool,
        (c) =>
          (c.tier === 1 ? 1.35 : c.tier === 2 ? 1.15 : 1) *
          (c.dist >= DESTINATION_SWEET_MIN && c.dist <= DESTINATION_SWEET_MAX ? 1.3 : 0.8),
      ) ?? pool[0];
  }

  state.destination = chosen.cityId;
  state.destinationStartDistance = chosen.dist;
  fx.push({ t: 'destination', cityId: chosen.cityId });
  const city = data.cities.find((c) => c.id === chosen.cityId);
  fx.push({
    t: 'toast',
    text: `新しい目的地は ${city?.nameJa ?? chosen.cityId}（最短 ${chosen.dist} 歩）。`,
  });
}

function farthest<T extends { dist: number }>(candidates: T[]): T[] {
  const max = Math.max(...candidates.map((c) => c.dist));
  return candidates.filter((c) => c.dist === max);
}

// ---------------------------------------------------------------- public step

export function step(
  data: GameData,
  state: GameState,
  playerId: number,
  action: Action,
): StepResult {
  // 無制限ゲームを終える操作はテーブル全体の操作で、手番を持たないホストも実行できる。
  // （オンラインでは RoomController がホストの接続だけに許可する）
  if (action.t === 'end_game') {
    // The wire supplies `mode`; only the two documented values are accepted. An unknown/missing
    // value must be a no-op with `illegal` (state and seq unchanged), never a silent 'final_year'.
    const mode: unknown = action.mode;
    if (mode !== 'final_year' && mode !== 'now') {
      throw new EngineError('illegal', 'ゲームの終え方が不正です');
    }
    const next = structuredClone(state);
    const fx: Fx[] = [];
    endGame(data, next, fx, playerId, mode);
    return { state: next, fx };
  }
  const actor = actorOf(state);
  if (actor === null || playerId !== actor) {
    throw new EngineError('not_your_turn', 'this seat is not the active actor');
  }
  const next = structuredClone(state);
  const fx: Fx[] = [];
  // 旧版のセーブを引き継いだ直後でも、この操作から年度の事実を記録できるようにする。
  ensureYearFacts(next);
  switch (next.phase.t) {
    case 'turn_start':
      onTurnStart(data, next, fx, action);
      break;
    case 'choose_dest':
      onChooseDest(data, next, fx, action);
      break;
    case 'buy':
      onBuy(data, next, fx, action);
      break;
    case 'shop':
      onShop(data, next, fx, action);
      break;
    case 'event':
      onEventChoice(data, next, fx, action);
      break;
    case 'card_target':
      onCardTarget(data, next, fx, action);
      break;
    case 'skill_target':
      onSkillTarget(data, next, fx, action);
      break;
    case 'discard':
      onDiscard(data, next, fx, action);
      break;
    case 'sell':
      onSell(data, next, fx, action);
      break;
    case 'year_end':
      onAck(data, next, fx, action);
      break;
    case 'game_over':
      throw new EngineError('not_your_turn', 'the game is over');
    default: {
      const never: never = next.phase;
      throw new EngineError('illegal', `unknown phase ${JSON.stringify(never)}`);
    }
  }
  return { state: next, fx };
}

function illegal(message: string): never {
  throw new EngineError('illegal', message);
}

// ---------------------------------------------------------------- turn start & cards

function onTurnStart(data: GameData, state: GameState, fx: Fx[], action: Action): void {
  if (action.t === 'roll') {
    resolveRoll(data, state, fx, 1);
    return;
  }
  if (action.t === 'use_card') {
    useCard(data, state, fx, action.cardId);
    return;
  }
  if (action.t === 'use_skill') {
    if (!canUseSkill(data, state, state.players[state.current])) illegal('skill is not available');
    beginSkill(data, state, fx);
    return;
  }
  illegal(`action ${action.t} is not legal at turn start`);
}

function useCard(data: GameData, state: GameState, fx: Fx[], cardId: string): void {
  const player = state.players[state.current];
  if (!player.cards.includes(cardId)) illegal('card not in hand');
  if (!isCardId(cardId)) illegal('card is not implemented');
  if (isAutoCard(cardId)) illegal(`${cardId} is consumed automatically, not played`);
  const reason = cardUseBlockReason(data, state, player.id, cardId);
  if (reason) illegal(reason);

  const targetKind = CARD_TARGETS[cardId];
  if (targetKind !== null) {
    const options = cardTargetOptions(data, state, cardId);
    if (options.length === 0) illegal('card has no legal target');
    removeCard(player.cards, cardId);
    // 対象札の使用カットイン・音声は確定時（onCardTarget）に出す。取消では再生しない。
    state.phase = { t: 'card_target', cardId, options };
    return;
  }

  removeCard(player.cards, cardId);
  fx.push({ t: 'card_use', playerId: player.id, cardId });

  switch (cardId) {
    case 'express2':
      resolveRoll(data, state, fx, 2);
      return;
    case 'express3':
      resolveRoll(data, state, fx, 3);
      return;
    case 'tariff': {
      let gained = 0;
      for (const other of state.players) {
        if (other.id === player.id) continue;
        // 徴収額が0の相手では防御を焼かない（report 156 §3 note 2）。ゼロ額の cash も出さない。
        const amount = Math.max(0, other.cash) * 0.05;
        if (amount <= 0) continue;
        if (consumeShield(state, other.id, fx, 'hostile')) continue;
        other.cash -= amount;
        player.cash += amount;
        gained += amount;
        fx.push({ t: 'cash', playerId: other.id, delta: -amount, reason: '関税' });
        fx.push({ t: 'cash', playerId: player.id, delta: amount, reason: '関税' });
      }
      fx.push({ t: 'toast', text: `関税カードで ${formatOku(gained)}を徴収した。` });
      resolveRoll(data, state, fx, 1);
      return;
    }
    case 'subsidy': {
      const amount = 40 * yearScale(state);
      player.cash += amount;
      fx.push({ t: 'cash', playerId: player.id, delta: amount, reason: '謎の補助金' });
      resolveRoll(data, state, fx, 1);
      return;
    }
    case 'bailout': {
      const debt = Math.max(0, -player.cash);
      const others = state.players.filter((p) => p.id !== player.id);
      if (debt <= 0 || others.length === 0) {
        fx.push({ t: 'toast', text: '借金がなかったので肩代わりは空振りに終わった。' });
      } else {
        const share = debt / others.length;
        for (const other of others) {
          other.cash -= share;
          fx.push({ t: 'cash', playerId: other.id, delta: -share, reason: '肩代わり' });
          settleDebtAutomatically(data, state, fx, other.id);
        }
        player.cash += debt;
        fx.push({ t: 'cash', playerId: player.id, delta: debt, reason: '肩代わり' });
        fx.push({ t: 'toast', text: `借金 ${formatOku(debt)}を全員で等分に肩代わりした。` });
      }
      resolveRoll(data, state, fx, 1);
      return;
    }
    case 'golden_egg': {
      const amount = annualIncome(data, state, player.id) * 0.3;
      player.cash += amount;
      fx.push({ t: 'cash', playerId: player.id, delta: amount, reason: '金の卵' });
      resolveRoll(data, state, fx, 1);
      return;
    }
    case 'insider': {
      chooseDestination(data, state, fx, player.nodeId, { kind: 'nearest', minDistance: 20 });
      resolveRoll(data, state, fx, 1);
      return;
    }
    case 'pumpkin_relief': {
      const quote = pumpkinReliefQuote(data, state, player.id);
      if (quote.reason || !(quote.amount > 0)) illegal(quote.reason ?? '生活給付を受け取れません');
      player.cash += quote.amount;
      fx.push({ t: 'cash', playerId: player.id, delta: quote.amount, reason: '生活給付' });
      fx.push({ t: 'toast', text: `かぼちゃの生活給付で ${formatOku(quote.amount)}を受け取った。` });
      resolveRoll(data, state, fx, 1);
      return;
    }
    case 'rabbit_deadline': {
      const plan = rabbitDeadlinePlan(data, state, player.id);
      if (!plan.legal) illegal(plan.reason ?? '締切を延長できません');
      // 候補は ASCII 都市ID順のまま1回だけ抽選する（report 156 §3 note 3）。
      const chosen = weightedPick(state, plan.candidates, rabbitCandidateWeight) ?? plan.candidates[0];
      if (!chosen) illegal('条件を満たす目的地がありません');
      state.destination = chosen.cityId;
      state.destinationStartDistance = chosen.dist;
      fx.push({ t: 'destination', cityId: chosen.cityId });
      const city = data.cities.find((c) => c.id === chosen.cityId);
      fx.push({
        t: 'toast',
        text: `締切延長。新しい目的地は ${city?.nameJa ?? chosen.cityId}（最短 ${chosen.dist} 歩）。`,
      });
      resolveRoll(data, state, fx, 1);
      return;
    }
    case 'piper_settlement': {
      const blocked = piperSettlementBlockReason(state, player.id);
      if (blocked) illegal(blocked);
      const cost = piperSettlementCost(state);
      player.cash -= cost;
      fx.push({ t: 'cash', playerId: player.id, delta: -cost, reason: '手切れ金' });
      transferPiper(state, fx, null, `${player.name} は手切れ金 ${formatOku(cost)}を払い、取り立て屋を帰した。`);
      fx.push({ t: 'toast', text: `手切れ金 ${formatOku(cost)}で、取り立て屋の縁を切った。` });
      resolveRoll(data, state, fx, 1);
      return;
    }
    case 'underdog': {
      if (!playUnderdogCard(data, state, fx, player.id)) {
        illegal('下剋上の豆は最下位のときだけ使える');
      }
      resolveRoll(data, state, fx, 1);
      return;
    }
    default:
      illegal(`card ${cardId} has no implementation`);
  }
}

/**
 * `Phase.card_target.options` encoding (UI / CPU contract):
 *  - stop / piper_pass: player id as a string ("0".."3")
 *  - takeover / straw_liquidation: "p:<propertyId>"
 *  - pegasus / carpet / rocket / dwarf_branch_tour / wolf_monopoly_levy: city board node id ("c:<cityId>")
 */
function cardTargetOptions(data: GameData, state: GameState, cardId: string): string[] {
  const player = state.players[state.current];
  switch (cardId) {
    case 'stop':
    case 'piper_pass': {
      if (cardId === 'piper_pass' && state.piper.holder !== player.id) return [];
      return state.players
        .filter((p) => p.id !== player.id)
        .map((p) => String(p.id))
        .sort();
    }
    case 'straw_liquidation':
      return strawLiquidationTargets(data, state, player.id);
    case 'wolf_monopoly_levy':
      return wolfMonopolyLevyTargets(data, state, player.id);
    case 'dwarf_branch_tour':
      return dwarfTourTargets(data, state, player.id);
    case 'takeover': {
      const options: string[] = [];
      for (const city of data.cities) {
        for (const property of city.properties) {
          const owner = state.owner[property.id];
          if (owner === undefined || owner === player.id) continue;
          const cost = takeoverCost(data, state, property.id);
          if (player.cash >= cost) options.push(`p:${property.id}`);
        }
      }
      return options.sort();
    }
    case 'pegasus': {
      const airports = data.cities
        .filter((c) => c.realm === undefined && c.airport)
        .map((c) => nodeForCity(data, c.id))
        .filter((n): n is string => n !== null)
        .sort();
      const allowed = filterWarpTargets(data, state, airports);
      if (allowed.length > 0) return allowed;
      // どの空港も目的地の近くという異常時でも、カードを不発にしない（いちばん遠い空港へ）。
      return airports
        .slice()
        .sort(
          (a, b) =>
            stepsAfterWarp(data, state, b) - stepsAfterWarp(data, state, a) || a.localeCompare(b),
        )
        .slice(0, 1);
    }
    case 'rocket': {
      // 目的地の目の前へは降りられない（最後の数マスは歩いて競う）。
      const options = filterWarpTargets(data, state, worldCityNodeIds(data));
      if (realmEntryNodeId(data, 'space')) options.push('r:space');
      return options.sort();
    }
    case 'carpet': {
      const destNode = nodeForCity(data, state.destination);
      if (!destNode) return [];
      interface Cand {
        nodeId: string;
        dist: number;
        cityId: string;
      }
      const all: Cand[] = data.cities
        .filter((c) => c.realm === undefined)
        .map((c) => {
          const nodeId = nodeForCity(data, c.id);
          return nodeId ? { nodeId, cityId: c.id, dist: shortestDistance(data, destNode, nodeId) } : null;
        })
        .filter((c): c is Cand => c !== null && Number.isFinite(c.dist));
      const inRange = all.filter((c) => c.dist >= 5 && c.dist <= 10);
      const pool =
        inRange.length > 0
          ? inRange
          : all.slice().sort((a, b) => (a.dist !== b.dist ? a.dist - b.dist : a.cityId.localeCompare(b.cityId))).slice(0, 1);
      return pool.map((c) => c.nodeId).sort();
    }
    default:
      return [];
  }
}

function takeoverCost(data: GameData, state: GameState, propertyId: string): number {
  return currentPrice(data, state, propertyId) * 1.5;
}

// ---------------------------------------------------------------- dice & movement

function resolveRoll(data: GameData, state: GameState, fx: Fx[], diceCount: number): void {
  const player = state.players[state.current];
  const values: number[] = [];
  for (let i = 0; i < diceCount; i += 1) values.push(randInt(state, 1, 6));
  let total = values.reduce((sum, v) => sum + v, 0);

  // Sailor choice for this engine: +1 when the player starts the move on a port city or on
  // any node adjacent to a sea edge (rather than inspecting "the first edge taken", which is
  // unknowable before the player picks a destination path).
  const sailor = characterPerk(data, state, player.id) === 'sailor' && isPortOrAdjacentSea(data, player.nodeId);
  if (sailor) total += 1;

  fx.push({ t: 'dice', values });
  if (sailor) fx.push({ t: 'toast', text: '船員の勘で出目 +1！' });

  const destinationNode = nodeForCity(data, state.destination);
  const realm = nodeRealm(data, player.nodeId);
  const portalStops = realm === 'world' ? null : new Set(portalNodeIds(data, realm));
  let options = reachableInExactly(
    data,
    player.nodeId,
    total,
    null,
    destinationNode,
    portalStops,
  );
  if (options.length === 0) {
    fx.push({ t: 'toast', text: '進めるマスがなく、手番を終えた。' });
    endTurn(data, state, fx);
    return;
  }
  state.phase = { t: 'choose_dest', roll: total, options, dice: diceCount };
}

function onChooseDest(data: GameData, state: GameState, fx: Fx[], action: Action): void {
  if (action.t !== 'move') illegal(`action ${action.t} is not legal while choosing a destination`);
  const phase = state.phase;
  if (phase.t !== 'choose_dest') illegal('not choosing a destination');
  const option = phase.options.find((o) => o.nodeId === action.nodeId);
  if (!option) illegal('node is not one of the rolled options');
  moveAlong(data, state, fx, option, phase.dice ?? 1);
}

function moveAlong(
  data: GameData,
  state: GameState,
  fx: Fx[],
  option: MoveOption,
  diceCount: number,
): void {
  const player = state.players[state.current];
  const startNode = player.nodeId;
  fx.push({ t: 'move', playerId: player.id, path: option.path, dice: diceCount });

  for (const nodeId of option.path) {
    setPlayerNode(data, state, player, nodeId);
    const others = state.players.filter((p) => p.id !== player.id && p.nodeId === nodeId);
    if (others.length === 0) continue;

    if (state.piper.holder === player.id) {
      const victim = others[0];
      transferPiper(
        state,
        fx,
        victim.id,
        `${player.name} が通過した ${victim.name} に取り立て屋を押し付けた！`,
        { keepForm: true },
      );
      sayCharacterLine(data, state, victim.id, 'piper_get', fx);
    }

    if (characterPerk(data, state, player.id) === 'pickpocket') {
      for (const other of others) {
        const amount = Math.max(0, other.cash) * 0.02;
        if (amount <= 0) continue;
        other.cash -= amount;
        player.cash += amount;
        fx.push({ t: 'cash', playerId: other.id, delta: -amount, reason: 'スリ' });
        fx.push({ t: 'cash', playerId: player.id, delta: amount, reason: 'スリ' });
      }
    }
  }

  player.prevNodeId =
    option.path.length >= 2 ? option.path[option.path.length - 2] : startNode;

  const finalNode = getGraph(data).nodes.get(player.nodeId);
  if (finalNode?.kind === 'portal') {
    exitPortal(data, state, fx, player);
    return;
  }
  if (finalNode?.kind === 'city' && finalNode.cityId === state.destination) {
    if (claimDestination(data, state, fx, player)) return;
  }
  processLanding(data, state, fx);
}

/** Returns true when the player was sent to heaven and must skip the city landing. */
function claimDestination(data: GameData, state: GameState, fx: Fx[], player: PlayerState): boolean {
  const cityId = state.destination;
  const cityNode = nodeForCity(data, cityId);
  if (!cityNode) return false;
  const startDistance = state.destinationStartDistance ?? 20;
  const bonus = destinationBonus(state, startDistance) * destinationBonusMultiplier(state);
  player.cash += bonus;
  player.goals += 1;
  fx.push({ t: 'goal', playerId: player.id, cityId, bonus });
  fx.push({ t: 'cash', playerId: player.id, delta: bonus, reason: '目的地ボーナス' });
  sayCharacterLine(data, state, player.id, 'goal', fx);

  assignPiperToFarthest(data, state, fx, cityNode, player.id);
  chooseDestination(data, state, fx, player.nodeId, { kind: 'range' });
  if (player.goals === 3 && enterRealm(data, fx, player, 'heaven', '目的地3回目のごほうび。天国へ招待された！')) {
    sayCharacterLine(data, state, player.id, 'goal', fx);
    processLanding(data, state, fx);
    return true;
  }
  return false;
}

/** Sends a player to a realm entry node immediately (no landing processing). */
function enterRealm(
  data: GameData,
  fx: Fx[],
  player: PlayerState,
  realm: 'heaven' | 'hell' | 'space',
  message: string,
): boolean {
  const entry = realmEntryNodeId(data, realm);
  if (!entry) return false;
  player.nodeId = entry;
  player.prevNodeId = null;
  fx.push({ t: 'warp', playerId: player.id, nodeId: entry, via: 'realm' });
  fx.push({ t: 'toast', text: message });
  return true;
}

// ---------------------------------------------------------------- landing squares

function processLanding(data: GameData, state: GameState, fx: Fx[]): void {
  const player = state.players[state.current];
  const node = getGraph(data).nodes.get(player.nodeId);
  if (!node) {
    endTurn(data, state, fx);
    return;
  }
  switch (node.kind) {
    case 'city': {
      const cityId = node.cityId;
      if (!cityId) {
        endTurn(data, state, fx);
        return;
      }
      // 寄り道依頼の駅なら、買い物の前に報酬を払って次の依頼を出す。
      claimErrand(data, state, fx, player);
      state.phase = { t: 'buy', cityId };
      const city = data.cities.find((c) => c.id === cityId);
      fx.push({ t: 'toast', text: `${city?.nameJa ?? cityId} に到着。物件を購入できる。` });
      return;
    }
    case 'blue': {
      let amount = randInt(state, 8, 20) * yearScale(state);
      if (node.realm) amount *= REALMS[node.realm].blueMult;
      if (characterPerk(data, state, player.id) === 'lucky') amount *= 1.3;
      amount *= finalYearBlueMultiplier(data, state, player.id);
      player.cash += amount;
      fx.push({ t: 'cash', playerId: player.id, delta: amount, reason: '青マス' });
      sayCharacterLine(data, state, player.id, 'blue', fx);
      endTurn(data, state, fx);
      return;
    }
    case 'red': {
      let amount = randInt(state, 5, 15) * yearScale(state);
      if (node.realm) amount *= REALMS[node.realm].redMult;
      if (characterPerk(data, state, player.id) === 'tough') amount *= 0.6;
      if (consumeShield(state, player.id, fx, 'red')) amount = 0;
      if (amount > 0) {
        player.cash -= amount;
        fx.push({ t: 'cash', playerId: player.id, delta: -amount, reason: '赤マス' });
      }
      sayCharacterLine(data, state, player.id, 'red', fx);
      if (player.cash < 0 && ownedProperties(data, state, player.id).length > 0) {
        state.phase = { t: 'sell' };
        fx.push({ t: 'toast', text: '資金不足！ 物件を売却して支払おう。' });
        return;
      }
      endTurn(data, state, fx);
      return;
    }
    case 'yellow': {
      const count = characterPerk(data, state, player.id) === 'card_shark' ? 2 : 1;
      const drawn = drawCards(data, state, count);
      for (const cardId of drawn) {
        player.cards.push(cardId);
        fx.push({ t: 'card_get', playerId: player.id, cardId });
      }
      if (drawn.length === 0) fx.push({ t: 'toast', text: 'カード山が空だった。' });
      const limit = handLimitFor(characterPerk(data, state, player.id));
      if (player.cards.length > limit) {
        state.phase = { t: 'discard' };
        fx.push({ t: 'toast', text: `手札上限 ${limit} 枚を超えた。カードを捨てよう。` });
        return;
      }
      endTurn(data, state, fx);
      return;
    }
    case 'news': {
      const event = pickEvent(data, state, node.realm ?? 'world');
      if (!event) {
        fx.push({ t: 'toast', text: 'ニュースは流れなかった。平和である。' });
        endTurn(data, state, fx);
        return;
      }
      markEventUsed(state, event);
      state.activeEventId = event.id;
      emitEventOpening(state, fx, event, player.id);
      if (event.choices && event.choices.length > 0) {
        state.phase = { t: 'event', eventId: event.id };
        return;
      }
      // docs/CONTENT.md: choices が無ければ effects を即適用。undefined を渡すと
      // 自動適用イベント（月替わり以外）が効果なしで閉じてしまう。
      applyEventAndFinish(data, state, fx, player.id, event.effects);
      return;
    }
    case 'shop': {
      const stock = drawCards(data, state, 5);
      state.phase = { t: 'shop', stock };
      fx.push({ t: 'toast', text: `カード売り場に到着。在庫 ${stock.length} 枚。` });
      return;
    }
    case 'portal': {
      exitPortal(data, state, fx, player);
      return;
    }
    case 'warp': {
      const tornado = nextRandom(state);
      if (tornado < 0.1) {
        const realm = tornado < 0.05 ? 'heaven' : 'hell';
        if (enterRealm(data, fx, player, realm, `オズの竜巻が ${REALMS[realm].nameJa} へ連れて行った！`)) {
          processLanding(data, state, fx);
          return;
        }
      }
      const destNode = nodeForCity(data, state.destination);
      const candidates = data.cities
        .filter((c) => c.realm === undefined)
        .map((c) => {
          const nodeId = nodeForCity(data, c.id);
          return nodeId
            ? { cityId: c.id, nodeId, dist: destNode ? shortestDistance(data, destNode, nodeId) : 0 }
            : null;
        })
        .filter((c): c is { cityId: string; nodeId: string; dist: number } => c !== null);
      if (candidates.length === 0) {
        fx.push({ t: 'toast', text: '竜巻は行き先を見つけられず、空を回って消えた。' });
        endTurn(data, state, fx);
        return;
      }
      const safe = candidates.filter((c) => c.dist > 15);
      const target = pickOne(state, safe.length > 0 ? safe : farthest(candidates));
      setPlayerNode(data, state, player, target.nodeId);
      player.prevNodeId = null;
      fx.push({ t: 'warp', playerId: player.id, nodeId: target.nodeId, via: 'tornado' });
      fx.push({ t: 'toast', text: `オズの竜巻に飛ばされ、${data.cities.find((c) => c.id === target.cityId)?.nameJa ?? target.cityId} へ。` });
      processLanding(data, state, fx);
      return;
    }
    default:
      endTurn(data, state, fx);
  }
}

// ---------------------------------------------------------------- portals

function exitPortal(data: GameData, state: GameState, fx: Fx[], player: PlayerState): void {
  const realm = nodeRealm(data, player.nodeId);
  if (realm === 'world') {
    endTurn(data, state, fx);
    return;
  }
  const info = REALMS[realm];
  const worlds = worldCityNodeIds(data);
  if (worlds.length === 0) {
    endTurn(data, state, fx);
    return;
  }

  if (info.exit === 'choose_airport') {
    const airports = data.cities
      .filter((c) => c.realm === undefined && c.airport)
      .map((c) => nodeForCity(data, c.id))
      .filter((id): id is string => id !== null)
      .sort();
    const allowed = filterWarpTargets(data, state, airports);
    if (allowed.length > 0) {
      state.phase = { t: 'card_target', cardId: 'portal', options: allowed };
      fx.push({ t: 'toast', text: '再突入する空港都市を選ぼう。' });
      return;
    }
    // どの空港も目的地に近すぎるなら、いちばん遠い空港へ強制帰還（行き場を失わせない）。
    const fallback = airports
      .slice()
      .sort(
        (a, b) =>
          stepsAfterWarp(data, state, b) - stepsAfterWarp(data, state, a) || a.localeCompare(b),
      )[0];
    if (fallback) {
      setPlayerNode(data, state, player, fallback);
      player.prevNodeId = null;
      fx.push({ t: 'warp', playerId: player.id, nodeId: fallback, via: 'realm' });
      fx.push({ t: 'toast', text: `${info.nameJa} から地上へ戻った。` });
      processLanding(data, state, fx);
      return;
    }
  }

  let target: string | null = null;
  if (info.exit === 'near_destination') {
    const destNode = nodeForCity(data, state.destination);
    if (destNode) {
      const allowed = filterWarpTargets(data, state, worlds);
      const pool = allowed.length > 0 ? allowed : worlds;
      const inRange = pool.filter((id) => {
        const d = shortestDistance(data, destNode, id);
        return d >= 5 && d <= 10;
      });
      const candidates =
        inRange.length > 0
          ? inRange
          : pool.slice().sort((a, b) => {
              const da = shortestDistance(data, destNode, a);
              const db = shortestDistance(data, destNode, b);
              return da !== db ? da - db : a.localeCompare(b);
            });
      target = pickOne(state, candidates);
    }
  } else {
    target = randomWorldCityNodeId(data, state);
  }
  if (!target) {
    endTurn(data, state, fx);
    return;
  }
  setPlayerNode(data, state, player, target);
  player.prevNodeId = null;
  fx.push({ t: 'warp', playerId: player.id, nodeId: target, via: 'realm' });
  fx.push({ t: 'toast', text: `${info.nameJa} から地上へ戻った。` });
  processLanding(data, state, fx);
}

// ---------------------------------------------------------------- event & card target resolution

function onEventChoice(data: GameData, state: GameState, fx: Fx[], action: Action): void {
  if (action.t !== 'choose') illegal(`action ${action.t} is not legal during an event`);
  const phase = state.phase;
  if (phase.t !== 'event') illegal('not resolving an event');
  // 取り立て屋の示談（1回休みの 2 択）は専用の解決。event 定義は data.events にも入るが、
  // テスト用 fixture でも動くよう id で先に分岐する。
  if (phase.eventId === PIPER_DEAL_EVENT_ID) {
    if (!Number.isInteger(action.index) || action.index < 0 || action.index > 1) {
      illegal('invalid piper deal choice');
    }
    const outcome = applyPiperDeal(data, state, fx, action.index);
    fx.push({ t: 'event_close' });
    state.activeEventId = null;
    if (outcome === 'rest') {
      const player = state.players[state.current];
      player.skipTurns = Math.max(0, player.skipTurns - 1);
      fx.push({ t: 'skip', playerId: player.id });
      advanceTurn(data, state, fx);
      return;
    }
    state.phase = { t: 'turn_start' };
    return;
  }
  // 物件没収の示談（差し出す / 示談金）。どちらを選んでも手番は続く。
  if (phase.eventId === PIPER_CONFISCATE_EVENT_ID) {
    if (!Number.isInteger(action.index) || action.index < 0 || action.index > 1) {
      illegal('invalid piper confiscation choice');
    }
    applyPiperConfiscationDeal(data, state, fx, action.index);
    fx.push({ t: 'event_close' });
    state.activeEventId = null;
    state.phase = { t: 'turn_start' };
    return;
  }
  // 取り立て屋の号外（特報 8 本）。金額・枚数は開いた時点の eventFlags に固定済み。
  // 続行先は既存の取り立てと同じで、手番を消費する択だけ skip → advanceTurn に乗る。
  if (isPiperSpecialEventId(phase.eventId)) {
    if (!Number.isInteger(action.index) || action.index < 0 || action.index > 1) {
      illegal('invalid piper special choice');
    }
    const outcome = applyPiperSpecial(data, state, fx, phase.eventId, action.index);
    fx.push({ t: 'event_close' });
    state.activeEventId = null;
    const player = state.players[state.current];
    if (outcome === 'end_turn') {
      fx.push({ t: 'skip', playerId: player.id });
      advanceTurn(data, state, fx);
      return;
    }
    if (player.cash < 0 && ownedProperties(data, state, player.id).length > 0) {
      state.phase = { t: 'sell' };
      fx.push({ t: 'toast', text: '支払いで資金不足になった。物件を売却しよう。' });
      return;
    }
    state.phase = { t: 'turn_start' };
    return;
  }
  const event = data.events.find((e) => e.id === phase.eventId);
  if (!event) illegal('event not found');
  if (!event.choices || !Number.isInteger(action.index) || action.index < 0 || action.index >= event.choices.length) {
    illegal('invalid event choice');
  }
  const choice = event.choices[action.index];
  // 何を選んだかをナレーターが実況する（名前を出さないので CPU の選択でも同じ 1 本）。
  fx.push({ t: 'say', speaker: 'narrator', text: choiceMadeSpeech(choice.label) });
  for (const line of choice.reply ?? []) {
    fx.push({
      t: 'say',
      speaker: line.speaker,
      text: line.text,
      ...(line.speaker === 'self' ? { playerId: state.current } : {}),
    });
  }
  applyEventAndFinish(data, state, fx, state.current, choice.effects);
}

function applyEventAndFinish(
  data: GameData,
  state: GameState,
  fx: Fx[],
  actor: number,
  effects: Parameters<typeof applyEffects>[3],
): void {
  const effectsBefore = fx.length;
  applyEffects(data, state, fx, effects, actor);
  // 結果の実況。数値は画面の演出に任せ、声は「何が起きたか」の種類だけを 1 文で読む。
  const resultSpeech = eventResultSpeech(effects, fx.slice(effectsBefore));
  if (resultSpeech) fx.push({ t: 'say', speaker: 'narrator', text: resultSpeech });
  fx.push({ t: 'event_close' });
  state.activeEventId = null;
  finishAfterEffects(data, state, fx);
}

function finishAfterEffects(
  data: GameData,
  state: GameState,
  fx: Fx[],
): void {
  const player = state.players[state.current];
  if (player.cash < 0 && ownedProperties(data, state, player.id).length > 0) {
    state.phase = { t: 'sell' };
    fx.push({ t: 'toast', text: '支払いで資金不足になった。物件を売却しよう。' });
    return;
  }
  const limit = handLimitFor(characterPerk(data, state, player.id));
  if (player.cards.length > limit) {
    state.phase = { t: 'discard' };
    fx.push({ t: 'toast', text: `手札上限 ${limit} 枚を超えた。カードを捨てよう。` });
    return;
  }
  finishTurnSegment(data, state, fx);
}

const MONTHLY_EVENT_CHANCE = 0.3;

/** 30% chance at the start of a new month; true when an event was opened. */
function maybeStartMonthlyEvent(data: GameData, state: GameState, fx: Fx[]): boolean {
  const event = pickMonthlyEvent(data, state);
  if (!event) return false;
  if (nextRandom(state) >= MONTHLY_EVENT_CHANCE) return false;
  markEventUsed(state, event);
  state.activeEventId = event.id;
  state.pendingTurnStart = true;
  emitEventOpening(state, fx, event, state.current);
  if (event.choices && event.choices.length > 0) {
    state.phase = { t: 'event', eventId: event.id };
    return true;
  }
  applyEventAndFinish(data, state, fx, state.current, event.effects);
  return true;
}

/** Monthly events pause before the turn; resume it instead of advancing to the next player. */
function finishTurnSegment(data: GameData, state: GameState, fx: Fx[]): void {
  if (state.pendingTurnStart) {
    state.pendingTurnStart = false;
    beginTurn(data, state, fx);
    return;
  }
  endTurn(data, state, fx);
}

function onSkillTarget(data: GameData, state: GameState, fx: Fx[], action: Action): void {
  const phase = state.phase;
  if (phase.t !== 'skill_target') illegal('not choosing a skill target');
  if (action.t === 'cancel') {
    state.phase = { t: 'turn_start' };
    fx.push({ t: 'toast', text: '固有技の発動を取りやめた。' });
    return;
  }
  if (action.t !== 'skill_target') illegal(`action ${action.t} is not legal while choosing a skill target`);
  if (!phase.options.includes(action.target)) illegal('target is not one of the skill options');
  fireSkill(data, state, fx, Number(action.target));
}

function onCardTarget(data: GameData, state: GameState, fx: Fx[], action: Action): void {
  const phase = state.phase;
  if (phase.t !== 'card_target') illegal('not choosing a card target');
  if (action.t === 'cancel') {
    if (phase.cardId === 'portal') illegal('portal exit cannot be cancelled');
    const player = state.players[state.current];
    player.cards.push(phase.cardId);
    state.phase = { t: 'turn_start' };
    fx.push({ t: 'toast', text: 'カードの使用を取り消した。' });
    return;
  }
  if (action.t !== 'card_target') illegal(`action ${action.t} is not legal while choosing a card target`);
  if (!phase.options.includes(action.target)) illegal('target is not one of the options');
  const player = state.players[state.current];
  if (phase.cardId !== 'portal') {
    // The card leaves the hand at selection but the public use (cut-in / voice) is the confirmation.
    fx.push({ t: 'card_use', playerId: player.id, cardId: phase.cardId });
  }

  switch (phase.cardId) {
    case 'stop': {
      const target = state.players[Number(action.target)];
      if (!target) illegal('invalid player target');
      if (consumeShield(state, target.id, fx, 'hostile')) {
        resolveRoll(data, state, fx, 1);
        return;
      }
      target.skipTurns += 1;
      fx.push({ t: 'toast', text: `${target.name} は牛歩法案で1回休みになった。` });
      resolveRoll(data, state, fx, 1);
      return;
    }
    case 'piper_pass': {
      const target = state.players[Number(action.target)];
      if (!target) illegal('invalid player target');
      if (consumeShield(state, target.id, fx, 'hostile')) {
        resolveRoll(data, state, fx, 1);
        return;
      }
      transferPiper(state, fx, target.id, `${player.name} は取り立て屋を ${target.name} に押し付けた！`, {
        keepForm: true,
      });
      sayCharacterLine(data, state, target.id, 'piper_get', fx);
      resolveRoll(data, state, fx, 1);
      return;
    }
    case 'takeover': {
      if (!action.target.startsWith('p:')) illegal('invalid takeover target');
      const propertyId = action.target.slice(2);
      const ownerId = state.owner[propertyId];
      if (ownerId === undefined || ownerId === player.id) illegal('property cannot be taken over');
      const cost = takeoverCost(data, state, propertyId);
      if (player.cash < cost) illegal('not enough cash for takeover');
      const owner = state.players[ownerId];
      if (consumeShield(state, ownerId, fx, 'hostile')) {
        fx.push({ t: 'say', speaker: 'narrator', text: NARRATION.takeoverBlocked });
        resolveRoll(data, state, fx, 1);
        return;
      }
      player.cash -= cost;
      owner.cash += cost;
      state.owner[propertyId] = player.id;
      fx.push({ t: 'cash', playerId: player.id, delta: -cost, reason: '敵対的買収' });
      fx.push({ t: 'cash', playerId: owner.id, delta: cost, reason: '敵対的買収' });
      const ref = findProperty(data, propertyId);
      if (ref) markMonopolyIfComplete(data, state, player.id, ref.cityId);
      const mono = ref ? monopolises(data, state, player.id, ref.cityId) : false;
      fx.push({ t: 'buy', playerId: player.id, propertyId, monopoly: mono });
      fx.push({ t: 'toast', text: `${owner.name} から ${ref?.property.name ?? propertyId} を ${formatOku(cost)}で強制買収した。` });
      fx.push({ t: 'say', speaker: 'narrator', text: NARRATION.buyout });
      resolveRoll(data, state, fx, 1);
      return;
    }
    case 'straw_liquidation': {
      if (!action.target.startsWith('p:')) illegal('invalid liquidation target');
      const propertyId = action.target.slice(2);
      const quote = strawLiquidationQuote(data, state, player.id, propertyId);
      if (!quote) illegal('property cannot be liquidated');
      delete state.owner[propertyId];
      player.cash += quote.gross;
      fx.push({ t: 'sell', playerId: player.id, propertyId, amount: quote.gross });
      fx.push({ t: 'cash', playerId: player.id, delta: quote.gross, reason: 'わらしべ換金所' });
      const ref = findProperty(data, propertyId);
      fx.push({
        t: 'toast',
        text: `${ref?.property.name ?? propertyId} を ${formatOku(quote.gross)}で換金（時価の70% + 割増 ${formatOku(quote.bonus)}）。`,
      });
      if (quote.breaksMonopoly && ref) {
        fx.push({ t: 'toast', text: `${ref.city.nameJa} の独占が崩れた。` });
      }
      resolveRoll(data, state, fx, 1);
      return;
    }
    case 'wolf_monopoly_levy': {
      if (!action.target.startsWith('c:')) illegal('invalid levy target');
      const cityId = action.target.slice(2);
      const quote = wolfMonopolyLevyQuote(data, state, player.id, cityId);
      if (!quote) illegal('city is not a levyable monopoly');
      const owner = state.players[quote.ownerId];
      if (!owner) illegal('invalid monopoly owner');
      if (consumeShield(state, owner.id, fx, 'hostile')) {
        resolveRoll(data, state, fx, 1);
        return;
      }
      owner.cash -= quote.levy;
      player.cash += quote.reward;
      fx.push({ t: 'cash', playerId: owner.id, delta: -quote.levy, reason: '独占追徴' });
      fx.push({ t: 'cash', playerId: player.id, delta: quote.reward, reason: '独占追徴' });
      const city = data.cities.find((c) => c.id === cityId);
      fx.push({
        t: 'toast',
        text: `${owner.name} の独占都市 ${city?.nameJa ?? cityId} から ${formatOku(quote.levy)}を追徴（手取り ${formatOku(quote.reward)}）。`,
      });
      resolveRoll(data, state, fx, 1);
      return;
    }
    case 'dwarf_branch_tour': {
      if (!action.target.startsWith('c:')) illegal('invalid branch tour target');
      const cityId = action.target.slice(2);
      const quote = dwarfTourQuote(data, state, player.id, cityId);
      if (!quote) illegal('city is not a valid branch tour target');
      setPlayerNode(data, state, player, quote.nodeId);
      player.prevNodeId = null;
      fx.push({ t: 'warp', playerId: player.id, nodeId: quote.nodeId });
      const city = data.cities.find((c) => c.id === cityId);
      fx.push({ t: 'toast', text: `${city?.nameJa ?? cityId} の支店を視察。空き物件を購入できる。` });
      processLanding(data, state, fx);
      return;
    }
    case 'portal': {
      const node = getGraph(data).nodes.get(action.target);
      if (!node || node.kind !== 'city') illegal('invalid portal target');
      setPlayerNode(data, state, player, action.target);
      player.prevNodeId = null;
      fx.push({ t: 'warp', playerId: player.id, nodeId: action.target, via: 'realm' });
      if (node.cityId === state.destination && claimDestination(data, state, fx, player)) return;
      processLanding(data, state, fx);
      return;
    }
    case 'pegasus':
    case 'carpet':
    case 'rocket': {
      if (phase.cardId === 'rocket' && action.target === 'r:space') {
        const entry = realmEntryNodeId(data, 'space');
        if (!entry) illegal('space realm is not available');
        setPlayerNode(data, state, player, entry);
        player.prevNodeId = null;
        fx.push({ t: 'warp', playerId: player.id, nodeId: entry, via: 'rocket' });
        fx.push({ t: 'toast', text: 'ロケット便で宇宙ビジネス特区へ。' });
        processLanding(data, state, fx);
        return;
      }
      const node = getGraph(data).nodes.get(action.target);
      if (!node || node.kind !== 'city') illegal('invalid city target');
      const via = phase.cardId === 'pegasus' ? 'plane' : phase.cardId === 'carpet' ? 'carpet' : 'rocket';
      setPlayerNode(data, state, player, action.target);
      player.prevNodeId = null;
      fx.push({ t: 'warp', playerId: player.id, nodeId: action.target, via });
      if (node.cityId === state.destination && claimDestination(data, state, fx, player)) return;
      processLanding(data, state, fx);
      return;
    }
    default:
      illegal(`card ${phase.cardId} does not take a target`);
  }
}

// ---------------------------------------------------------------- shop

function shopPrice(data: GameData, state: GameState, cardId: string): number {
  const card = data.cards.find((c) => c.id === cardId);
  if (!card) illegal(`unknown card in shop: ${cardId}`);
  return card.price * yearScale(state);
}

function onShop(data: GameData, state: GameState, fx: Fx[], action: Action): void {
  const phase = state.phase;
  if (phase.t !== 'shop') illegal('not in a shop');
  const player = state.players[state.current];
  if (action.t === 'end_shop') {
    endTurn(data, state, fx);
    return;
  }
  if (action.t === 'buy_card') {
    const index = phase.stock.indexOf(action.cardId);
    if (index < 0) illegal('card is not in shop stock');
    if (player.cards.length >= handLimitFor(characterPerk(data, state, player.id))) {
      illegal('hand is full');
    }
    const price = shopPrice(data, state, action.cardId);
    if (player.cash < price) illegal('not enough cash');
    phase.stock.splice(index, 1);
    player.cash -= price;
    player.cards.push(action.cardId);
    fx.push({ t: 'cash', playerId: player.id, delta: -price, reason: 'カード購入' });
    fx.push({ t: 'card_get', playerId: player.id, cardId: action.cardId });
    fx.push({ t: 'toast', text: `${action.cardId} を ${formatOku(price)}で購入した。` });
    return;
  }
  if (action.t === 'sell_card') {
    if (!player.cards.includes(action.cardId)) illegal('card not in hand');
    const amount = shopPrice(data, state, action.cardId) * 0.5;
    removeCard(player.cards, action.cardId);
    player.cash += amount;
    fx.push({ t: 'cash', playerId: player.id, delta: amount, reason: 'カード売却' });
    fx.push({ t: 'toast', text: `${action.cardId} を ${formatOku(amount)}で売却した。` });
    return;
  }
  illegal(`action ${action.t} is not legal in a shop`);
}

// ---------------------------------------------------------------- buy / sell / discard

function onBuy(data: GameData, state: GameState, fx: Fx[], action: Action): void {
  const phase = state.phase;
  if (phase.t !== 'buy') illegal('not in the buy phase');
  const player = state.players[state.current];
  if (action.t === 'end_buy') {
    endTurn(data, state, fx);
    return;
  }
  if (action.t !== 'buy') {
    if (action.t === 'buyout') {
      resolveBuyout(data, state, fx, phase, player, action.propertyId);
      return;
    }
    illegal(`action ${action.t} is not legal while buying`);
  }

  const city = data.cities.find((c) => c.id === phase.cityId);
  const property = city?.properties.find((p) => p.id === action.propertyId);
  if (!city || !property) illegal('property does not belong to this city');
  if (state.owner[property.id] !== undefined) illegal('property already owned');
  const cost = purchasePrice(data, state, player.id, property.id);
  if (player.cash < cost) illegal('not enough cash');

  player.cash -= cost;
  state.owner[property.id] = player.id;
  markMonopolyIfComplete(data, state, player.id, city.id);
  const mono = monopolises(data, state, player.id, city.id);
  fx.push({ t: 'cash', playerId: player.id, delta: -cost, reason: '物件購入' });
  fx.push({ t: 'buy', playerId: player.id, propertyId: property.id, monopoly: mono });
  sayCharacterLine(data, state, player.id, 'buy', fx);
  if (mono) {
    fx.push({ t: 'toast', text: `${city.nameJa} を独占！ 決算収益が2倍になる。` });
    sayCharacterLine(data, state, player.id, 'monopoly', fx);
  }
}

/** `buy` フェーズの買収。1 訪問 1 回まで。手番は終わらない（同じ駅で空き物件も買える）。 */
function resolveBuyout(
  data: GameData,
  state: GameState,
  fx: Fx[],
  phase: Extract<GameState['phase'], { t: 'buy' }>,
  player: PlayerState,
  propertyId: string,
): void {
  const check = checkBuyout(
    data,
    state,
    player.id,
    phase.cityId,
    propertyId,
    phase.boughtOut === true,
  );
  if (!check.ok) illegal(check.reason);
  applyBuyout(data, state, fx, player.id, check.quote);
  phase.boughtOut = true;
}

function onSell(data: GameData, state: GameState, fx: Fx[], action: Action): void {
  if (action.t !== 'sell') illegal(`action ${action.t} is not legal while selling`);
  const player = state.players[state.current];
  if (state.owner[action.propertyId] !== player.id) illegal('you do not own this property');
  const amount = sellPrice(data, state, action.propertyId);
  delete state.owner[action.propertyId];
  player.cash += amount;
  fx.push({ t: 'sell', playerId: player.id, propertyId: action.propertyId, amount });
  fx.push({ t: 'cash', playerId: player.id, delta: amount, reason: '物件売却' });
  if (player.cash >= 0 || ownedProperties(data, state, player.id).length === 0) {
    const limit = handLimitFor(characterPerk(data, state, player.id));
    if (player.cards.length > limit) {
      state.phase = { t: 'discard' };
      fx.push({ t: 'toast', text: `手札上限 ${limit} 枚を超えた。カードを捨てよう。` });
      return;
    }
    finishTurnSegment(data, state, fx);
  }
}

function onDiscard(data: GameData, state: GameState, fx: Fx[], action: Action): void {
  if (action.t !== 'discard') illegal(`action ${action.t} is not legal while discarding`);
  const player = state.players[state.current];
  if (!removeCard(player.cards, action.cardId)) illegal('card not in hand');
  fx.push({ t: 'toast', text: `${player.name} は ${action.cardId} を捨てた。` });
  const limit = handLimitFor(characterPerk(data, state, player.id));
  if (player.cards.length <= limit) finishTurnSegment(data, state, fx);
}

function settleDebtAutomatically(
  data: GameData,
  state: GameState,
  fx: Fx[],
  playerId: number,
): void {
  const player = state.players[playerId];
  while (player.cash < 0 && ownedProperties(data, state, playerId).length > 0) {
    const cheapest = ownedProperties(data, state, playerId).sort((a, b) => {
      const pa = currentPrice(data, state, a.property.id);
      const pb = currentPrice(data, state, b.property.id);
      return pa !== pb ? pa - pb : a.property.id.localeCompare(b.property.id);
    })[0];
    const amount = sellPrice(data, state, cheapest.property.id);
    delete state.owner[cheapest.property.id];
    player.cash += amount;
    fx.push({ t: 'sell', playerId, propertyId: cheapest.property.id, amount });
    fx.push({ t: 'cash', playerId, delta: amount, reason: '自動売却' });
  }
}

// ---------------------------------------------------------------- turn advance & settlement

/**
 * assetHistory の上限（2026-11-29）。1ラウンド1点なので 99 年で 1,188 点、無制限 200 年で
 * 2,400 点になり、保存サイズとオンラインの状態メッセージを圧迫する。上限を超えたら 2 点おきに
 * 間引いて全期間の形を保つ（決定的）。グラフは間引かれた点をそのまま描く。
 */
export const ASSET_HISTORY_CAP = 240;

/**
 * `cashHistory` を `assetHistory` と同じ長さにそろえる。旧セーブ（項目なし）は、それまでの月を
 * `null`（内訳なし）で埋め、再開後の月から現金を記録する。旧ホストから引き継いで現金の列だけが
 * 短い場合は、先頭から対応する月として残し、足りない末尾を `null` で埋める（記録専用）。
 */
function alignCashHistory(state: GameState): (number | null)[][] {
  const history = state.assetHistory;
  const cash = state.cashHistory;
  if (cash && cash.length === history.length) return cash;
  const aligned: (number | null)[][] = history.map(() => state.players.map(() => null));
  if (cash) {
    const keep = Math.min(cash.length, history.length);
    for (let i = 0; i < keep; i += 1) {
      const row = cash[i];
      aligned[i] = state.players.map((_, playerIndex) => row?.[playerIndex] ?? null);
    }
  }
  return aligned;
}

function pushAssetHistory(state: GameState, totals: number[]): void {
  const cash = alignCashHistory(state);
  state.assetHistory.push(totals);
  cash.push(state.players.map((player) => player.cash));
  if (state.assetHistory.length > ASSET_HISTORY_CAP) {
    const thinned: number[][] = [];
    const thinnedCash: (number | null)[][] = [];
    for (let i = 0; i < state.assetHistory.length; i += 2) {
      thinned.push(state.assetHistory[i]);
      thinnedCash.push(cash[i]);
    }
    state.assetHistory = thinned;
    state.cashHistory = thinnedCash;
    return;
  }
  state.cashHistory = cash;
}

function endTurn(data: GameData, state: GameState, fx: Fx[]): void {
  state.activeEventId = null;
  advanceTurn(data, state, fx);
}

function advanceTurn(data: GameData, state: GameState, fx: Fx[]): void {
  const n = state.players.length;
  let guard = 0;
  for (;;) {
    state.current = (state.current + 1) % n;
    if (state.current === 0) {
      if (state.month === 3) {
        settleYear(data, state, fx);
        return;
      }
      state.month = state.month === 12 ? 1 : state.month + 1;
      state.round += 1;
      pushAssetHistory(state, state.players.map((p) => netWorth(data, state, p.id)));
      fx.push({ t: 'month', year: state.year, month: state.month });
      fx.push(...finalYearFx(state));
      maybeRedrawErrand(data, state, fx);
      runPiperMonthStart(state, fx);
      if (maybeStartMonthlyEvent(data, state, fx)) return;
    }
    const player = state.players[state.current];
    if (player.skipTurns > 0) {
      player.skipTurns -= 1;
      fx.push({ t: 'skip', playerId: player.id });
      guard += 1;
      if (guard > n * 10000) {
        for (const p of state.players) p.skipTurns = 0;
      }
      continue;
    }
    beginTurn(data, state, fx);
    return;
  }
}

function beginTurn(data: GameData, state: GameState, fx: Fx[]): void {
  state.pendingTurnStart = false;
  const player = state.players[state.current];
  if (player.skipTurns > 0) {
    player.skipTurns -= 1;
    fx.push({ t: 'skip', playerId: player.id });
    advanceTurn(data, state, fx);
    return;
  }
  state.phase = { t: 'turn_start' };
  fx.push({ t: 'turn', playerId: player.id });
  sayTurnLine(data, state, player.id, fx);

  const skip = runPiperTurnStart(data, state, fx);
  if (skip === 'skip') {
    player.skipTurns = Math.max(0, player.skipTurns - 1);
    fx.push({ t: 'skip', playerId: player.id });
    advanceTurn(data, state, fx);
    return;
  }
  if (state.phase.t === 'turn_start' && player.cash < 0 && ownedProperties(data, state, player.id).length > 0) {
    state.phase = { t: 'sell' };
    fx.push({ t: 'toast', text: '取り立てで資金不足になった。物件を売却しよう。' });
    return;
  }
}

function settleYear(data: GameData, state: GameState, fx: Fx[]): void {
  const year = state.year;
  const income: YearReport['income'] = [];
  for (const player of state.players) {
    const amount = annualIncome(data, state, player.id);
    player.cash += amount;
    income.push({ playerId: player.id, amount });
    fx.push({ t: 'cash', playerId: player.id, delta: amount, reason: '決算' });
  }

  state.industryMods = state.industryMods
    .map((m) => ({ ...m, yearsLeft: m.yearsLeft - 1 }))
    .filter((m) => m.yearsLeft > 0);
  tickCityMods(data, state, fx);

  const assets: YearReport['assets'] = state.players.map((p) => ({
    playerId: p.id,
    total: netWorth(data, state, p.id),
  }));
  const ranking = [...state.players]
    .sort((a, b) => {
      const wa = netWorth(data, state, a.id);
      const wb = netWorth(data, state, b.id);
      return wa !== wb ? wb - wa : a.id - b.id;
    })
    .map((p) => p.id);
  const headline = satiricalHeadline(data, state, ranking[0]);
  grantUnderdogCard(state, fx, ranking);
  const report: YearReport = { year, income, assets, headline, facts: captureYearFacts(state) };
  pushAssetHistory(state, assets.map((a) => a.total));
  state.round += 1;
  // Let a human player confirm the year-end settlement when any human is in the match.
  state.current = state.players.find((p) => !p.isCpu)?.id ?? 0;
  state.phase = { t: 'year_end', report };
  fx.push({ t: 'year_end', report });
}

function onAck(data: GameData, state: GameState, fx: Fx[], action: Action): void {
  if (action.t !== 'ack') illegal(`action ${action.t} is not legal at year end`);
  const finalYear = plannedFinalYear(state);
  if (finalYear !== null && state.year >= finalYear) {
    finishGame(data, state, fx);
    return;
  }
  state.year += 1;
  state.month = 4;
  state.current = 0;
  // 4 月へ進む境界で、新しい年度の基準総資産と年度内の印を作り直す。
  resetYearFacts(data, state);
  fx.push({ t: 'month', year: state.year, month: 4 });
  fx.push(...finalYearFx(state));
  if (!maybeStartMonthlyEvent(data, state, fx)) beginTurn(data, state, fx);
}

/** Ranking, win/lose lines and the `game_over` phase. Shared by the natural end and `end_game`. */
function finishGame(data: GameData, state: GameState, fx: Fx[]): void {
  const ranking = [...state.players]
    .sort((a, b) => {
      const wa = netWorth(data, state, a.id);
      const wb = netWorth(data, state, b.id);
      return wa !== wb ? wb - wa : a.id - b.id;
    })
    .map((p) => p.id);
  state.phase = { t: 'game_over', ranking };
  state.activeEventId = null;
  fx.push({ t: 'game_over', ranking });
  fx.push({ t: 'toast', text: `優勝は ${state.players[ranking[0]].name}！ 世界は今日も平和に格差した。` });
  sayCharacterLine(data, state, ranking[0], 'win', fx);
  if (ranking.length > 1) sayCharacterLine(data, state, ranking[ranking.length - 1], 'lose', fx);
}

/**
 * 無制限ゲームの終わり方（2026-11-29）。
 * - 'final_year': 今年度（3月なら来年度）を最終年にする。通常の最終年ルール・イベント・
 *   バナーがそのまま働き、その年度の決算後に結果が出る。
 * - 'now': 現在の総資産で即座に順位を確定する。
 * どちらも rng を使わず、どのクライアントでも同じ状態になる。
 */
function endGame(
  data: GameData,
  state: GameState,
  fx: Fx[],
  playerId: number,
  mode: 'final_year' | 'now',
): void {
  if (state.phase.t === 'game_over') {
    throw new EngineError('not_your_turn', 'the game is over');
  }
  if (!isUnlimitedYears(state.config.years)) {
    throw new EngineError('illegal', 'ゲームを終えるのは無制限モードだけです');
  }
  if (!state.players[playerId]) throw new EngineError('illegal', 'unknown player');
  if (state.players[playerId].isCpu) {
    throw new EngineError('illegal', 'CPU はゲームを終えられません');
  }
  if (mode === 'now') {
    // 対象選択中に「即終了」が来たら、預かっている札を手札へ戻して無効果で終える。
    // portal は手札のカードではないので戻さない（report 156 §3 note 5）。
    if (state.phase.t === 'card_target' && state.phase.cardId !== 'portal') {
      const holder = state.players[state.current];
      if (holder && !holder.cards.includes(state.phase.cardId)) {
        holder.cards.push(state.phase.cardId);
      }
    }
    finishGame(data, state, fx);
    return;
  }
  const existing = plannedFinalYear(state);
  if (existing !== null && state.year >= existing) {
    fx.push({ t: 'toast', text: 'すでに最終年です。' });
    return;
  }
  const target = endGameFinalYear(state);
  state.finalYear = state.finalYear === null || state.finalYear === undefined ? target : Math.min(state.finalYear, target);
  if (state.finalYear === state.year) {
    fx.push({ t: 'toast', text: `第 ${state.finalYear} 年が最終年。ここから逆転のチャンス。` });
    fx.push({ t: 'final_year', year: state.finalYear, rules: finalYearRules(state) });
  } else {
    fx.push({ t: 'toast', text: `来年度（第 ${state.finalYear} 年）が最終年になります。` });
  }
}