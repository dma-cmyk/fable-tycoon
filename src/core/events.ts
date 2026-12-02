// Event drawing and the Effect DSL interpreter (DESIGN §2.6).
//
// `applyEffects` is pure with respect to the caller's inputs: `step` hands it an already
// cloned state. It reports the side conditions the engine must route into a phase:
//   moved     - the actor was warped (no landing square is processed)
//   needsSell - the actor's cash is negative and they still own property
//   skipped   - the actor now has skipTurns > 0

import type {
  Effect,
  Fx,
  GameData,
  GameEventDef,
  GameState,
  Industry,
  RealmId,
  Who,
} from './types';
import { nextRandom, pickOne, shuffled, weightedPick } from './rng';
import { getGraph, nodeForCity, shortestDistance } from './graph';
import { setPlayerNode } from './yearFacts';
import {
  characterPerk,
  currentPrice,
  netWorth,
  ownedProperties,
  PRICE_MOD_MAX,
  PRICE_MOD_MIN,
  sellPrice,
  yearScale,
} from './economy';
import { drawCards, handLimitFor, isCardId } from './cards';
import { applyCityMod } from './cityMods';
import { isFinalYearActive } from './showdown';
import { transferPiper } from './piper';
import { REALMS, randomWorldCityNodeId, realmEntryNodeId } from './realm';
import { isWarpLandingAllowed } from './warpRules';
import { emitDialogueLines, sayCharacterLine } from './speech';
import {
  GAMBLE_LOSE_TOAST,
  GAMBLE_WIN_TOAST,
  eventOpeningSpeech,
  eventOpeningTail,
} from './eventSpeech';

/** 最終年イベントの重みブースト（最終年は逆転ドラマを濃くする）。 */
export const FINAL_YEAR_WEIGHT_BOOST = 3;
/** 直近この件数に出たイベントは再抽選しない（候補が尽きたら戻す）。 */
export const RECENT_EVENT_WINDOW = 12;
/** 最終月に、そのゲームで初めて出るイベントへ掛ける重み。 */
export const FINAL_MONTH_FRESH_BOOST = 2;
/**
 * recentEvents に残す件数の上限（2026-11-29）。判定は直近 RECENT_EVENT_WINDOW 件だけを見るので、
 * 長いゲームでも state とオンラインの状態メッセージが膨らまないよう、その 2 倍で切り詰める。
 */
export const RECENT_EVENT_HISTORY_CAP = RECENT_EVENT_WINDOW * 2;

function monthAllowed(event: GameEventDef, month: number): boolean {
  return !event.months || event.months.includes(month);
}

function realmAllowed(event: GameEventDef, realm: RealmId | 'world'): boolean {
  if (!event.realms || event.realms.length === 0) return realm === 'world';
  return event.realms.includes(realm);
}

/** 最終年イベントは最終年だけ、それ以外は通年。 */
function yearAllowed(event: GameEventDef, state: GameState): boolean {
  return !event.finalYear || isFinalYearActive(state);
}

/** 2段構えイベントの前提フラグ判定（古いセーブで eventFlags が無い場合も安全に false 扱い）。 */
function flagAllowed(event: GameEventDef, state: GameState): boolean {
  return !event.requiresFlag || Boolean(state.eventFlags?.[event.requiresFlag]);
}

/** 直近に出たイベント。候補が尽きたときは全候補へ戻す（乱数の回数は変えない）。 */
function withoutRecent(state: GameState, eligible: GameEventDef[]): GameEventDef[] {
  const recent = new Set((state.recentEvents ?? []).slice(-RECENT_EVENT_WINDOW));
  if (recent.size === 0) return eligible;
  const fresh = eligible.filter((e) => !recent.has(e.id));
  return fresh.length > 0 ? fresh : eligible;
}

function eventWeight(event: GameEventDef, state: GameState): number {
  let weight = event.weight;
  if (event.finalYear && isFinalYearActive(state)) weight *= FINAL_YEAR_WEIGHT_BOOST;
  if (isFinalYearActive(state) && state.month === 3 && !(state.recentEvents ?? []).includes(event.id)) {
    weight *= FINAL_MONTH_FRESH_BOOST;
  }
  return weight;
}

/** Picks a weighted, year-, month-, realm-, flag- and once-eligible news event. */
export function pickEvent(
  data: GameData,
  state: GameState,
  realm: RealmId | 'world' = 'world',
): GameEventDef | null {
  const eligible = data.events.filter(
    (e) =>
      e.monthly !== true &&
      e.weight > 0 &&
      state.year >= (e.minYear ?? 1) &&
      yearAllowed(e, state) &&
      monthAllowed(e, state.month) &&
      realmAllowed(e, realm) &&
      flagAllowed(e, state) &&
      (!e.once || !state.usedOnceEvents.includes(e.id)),
  );
  return weightedPick(state, withoutRecent(state, eligible), (e) => eventWeight(e, state));
}

/** Month-start event candidates; the 30% chance roll lives in engine.ts. */
export function pickMonthlyEvent(
  data: GameData,
  state: GameState,
  month: number = state.month,
): GameEventDef | null {
  const eligible = data.events.filter(
    (e) =>
      e.monthly === true &&
      e.weight > 0 &&
      state.year >= (e.minYear ?? 1) &&
      yearAllowed(e, state) &&
      monthAllowed(e, month) &&
      flagAllowed(e, state) &&
      (!e.once || !state.usedOnceEvents.includes(e.id)),
  );
  return weightedPick(state, withoutRecent(state, eligible), (e) => eventWeight(e, state));
}

export function markEventUsed(state: GameState, event: GameEventDef): void {
  if (event.once && !state.usedOnceEvents.includes(event.id)) {
    state.usedOnceEvents.push(event.id);
  }
  // 直近12件の再登場回避と最終月の「初出」判定に使う。長いゲームでも増え続けないよう上限で切る。
  const recent = (state.recentEvents ??= []);
  recent.push(event.id);
  if (recent.length > RECENT_EVENT_HISTORY_CAP) {
    recent.splice(0, recent.length - RECENT_EVENT_HISTORY_CAP);
  }
}

/** Emits the opening dialogue, then closes the event window. */
export function emitEventOpening(state: GameState, fx: Fx[], event: GameEventDef, actor: number): void {
  fx.push({ t: 'event_open', eventId: event.id, playerId: actor });
  // 本編の読み上げ: 見出し → 事実の読み上げ版。掛け合いのあとに問いかけ／予告を 1 行置く。
  // すべて say fx なので、クライアントのイベント演出（声の終わり待ち＋読み下限）に乗る。
  for (const text of eventOpeningSpeech(event)) {
    fx.push({ t: 'say', speaker: 'narrator', text });
  }
  emitDialogueLines(state, fx, event.lines, actor);
  fx.push({ t: 'say', speaker: 'narrator', text: eventOpeningTail(event) });
}

export function resolveTargets(
  data: GameData,
  state: GameState,
  who: Who,
  actor: number,
  targetId?: number,
): number[] {
  const ids = state.players.map((p) => p.id);
  switch (who) {
    case 'self':
      return ids.includes(actor) ? [actor] : [];
    case 'target':
      return targetId !== undefined && ids.includes(targetId) ? [targetId] : [];
    case 'all':
      return ids;
    case 'others':
      return ids.filter((id) => id !== actor);
    case 'richest':
    case 'poorest': {
      if (ids.length === 0) return [];
      let best = ids[0];
      for (const id of ids) {
        const a = netWorth(data, state, id);
        const b = netWorth(data, state, best);
        if (who === 'richest' ? a > b : a < b) best = id;
        // ties go to the lower player id (iteration order is ascending)
      }
      return [best];
    }
    case 'random_other': {
      const others = ids.filter((id) => id !== actor);
      return others.length === 0 ? [] : [pickOne(state, others)];
    }
    default:
      return [];
  }
}

/**
 * Applies an effect list in order. `targetId` backs `who: 'target'` (固有技で選んだ相手).
 * Events must not use `who: 'target'`: validate-data rejects it, and without a targetId it
 * resolves to nobody.
 */
export function applyEffects(
  data: GameData,
  state: GameState,
  fx: Fx[],
  effects: Effect[] | undefined,
  actor: number,
  targetId?: number,
): void {
  for (const effect of effects ?? []) applyEffect(data, state, fx, effect, actor, targetId);

  // Other players cannot enter a per-player sell phase mid-turn; settle them automatically.
  for (const player of state.players) {
    if (player.id === actor) continue;
    while (player.cash < 0 && ownedProperties(data, state, player.id).length > 0) {
      const cheapest = ownedProperties(data, state, player.id).sort(
        (a, b) => {
          const pa = currentPrice(data, state, a.property.id);
          const pb = currentPrice(data, state, b.property.id);
          return pa !== pb ? pa - pb : a.property.id.localeCompare(b.property.id);
        },
      )[0];
      const amount = sellPrice(data, state, cheapest.property.id);
      delete state.owner[cheapest.property.id];
      player.cash += amount;
      fx.push({ t: 'sell', playerId: player.id, amount, propertyId: cheapest.property.id });
    }
    const limit = handLimitFor(characterPerk(data, state, player.id));
    if (player.cards.length > limit) {
      const drop = shuffled(state, player.cards).slice(0, player.cards.length - limit);
      for (const cardId of drop) {
        const index = player.cards.indexOf(cardId);
        if (index >= 0) player.cards.splice(index, 1);
      }
      fx.push({ t: 'toast', text: `${player.name} の手札が上限を超えたため ${drop.length} 枚捨てた。` });
    }
  }
}

function applyEffect(
  data: GameData,
  state: GameState,
  fx: Fx[],
  effect: Effect,
  actor: number,
  targetId?: number,
): void {
  switch (effect.op) {
    case 'cash': {
      const amount = effect.amount * (effect.scale === false ? 1 : yearScale(state));
      for (const id of resolveTargets(data, state, effect.who, actor, targetId)) {
        const p = state.players[id];
        p.cash += amount;
        fx.push({ t: 'cash', playerId: id, delta: amount, reason: 'イベント' });
      }
      return;
    }
    case 'cash_pct': {
      for (const id of resolveTargets(data, state, effect.who, actor, targetId)) {
        const p = state.players[id];
        const delta = Math.max(0, p.cash) * (effect.pct / 100);
        p.cash += delta;
        fx.push({ t: 'cash', playerId: id, delta, reason: 'イベント' });
      }
      return;
    }
    case 'per_property': {
      const scale = effect.scale === false ? 1 : yearScale(state);
      for (const id of resolveTargets(data, state, effect.who, actor, targetId)) {
        const count = ownedProperties(data, state, id).filter(
          (ref) => effect.industry === 'any' || ref.property.industry === effect.industry,
        ).length;
        const delta = effect.perProperty * scale * count;
        state.players[id].cash += delta;
        fx.push({ t: 'cash', playerId: id, delta, reason: 'イベント物件収益' });
      }
      return;
    }
    case 'industry_mod': {
      state.industryMods.push({
        industry: effect.industry,
        mult: effect.mult,
        yearsLeft: effect.years,
        label: effect.label,
      });
      fx.push({ t: 'industry', industry: effect.industry, mult: effect.mult, label: effect.label });
      return;
    }
    case 'price_mod': {
      const prev = state.priceMod[effect.industry] ?? 1;
      const next = Math.min(
        PRICE_MOD_MAX,
        Math.max(PRICE_MOD_MIN, prev * effect.mult),
      );
      state.priceMod[effect.industry] = next;
      fx.push({
        t: 'toast',
        text: `${industryLabel(effect.industry)}の物件価格が ${Math.round((next - 1) * 100)}% 変動した。`,
      });
      return;
    }
    case 'sell': {
      for (const id of resolveTargets(data, state, effect.who, actor, targetId)) {
        forceSell(data, state, fx, id, effect.industry, effect.count, effect.priceMult);
      }
      return;
    }
    case 'card': {
      const count = effect.count ?? 1;
      for (const id of resolveTargets(data, state, effect.who, actor, targetId)) {
        const drawn = isCardId(effect.card) ? Array.from({ length: count }, () => effect.card) : drawCards(data, state, count);
        for (const cardId of drawn) {
          state.players[id].cards.push(cardId);
          fx.push({ t: 'card_get', playerId: id, cardId });
        }
      }
      return;
    }
    case 'move': {
      for (const id of resolveTargets(data, state, effect.who, actor, targetId)) {
        const nodeId = resolveMoveNode(data, state, id, effect.to);
        if (!nodeId) continue;
        setPlayerNode(data, state, state.players[id], nodeId);
        state.players[id].prevNodeId = null;
        fx.push({ t: 'warp', playerId: id, nodeId, via: 'event' });
      }
      return;
    }
    case 'skip': {
      for (const id of resolveTargets(data, state, effect.who, actor, targetId)) {
        state.players[id].skipTurns += effect.turns;
        fx.push({ t: 'toast', text: `${state.players[id].name} は ${effect.turns} 回休みになった。` });
      }
      return;
    }
    case 'piper': {
      const targets = resolveTargets(data, state, effect.to, actor, targetId);
      for (const id of targets) {
        transferPiper(state, fx, id, `イベントの力で ${state.players[id].name} に取り立て屋が移った！`);
        sayCharacterLine(data, state, id, 'piper_get', fx);
      }
      return;
    }
    case 'realm': {
      for (const id of resolveTargets(data, state, effect.who, actor, targetId)) {
        const node =
          effect.realm === 'world'
            ? randomWorldCityNodeId(data, state)
            : realmEntryNodeId(data, effect.realm);
        if (!node) continue;
        setPlayerNode(data, state, state.players[id], node);
        state.players[id].prevNodeId = null;
        fx.push({ t: 'warp', playerId: id, nodeId: node, via: 'realm' });
        fx.push({
          t: 'toast',
          text:
            effect.realm === 'world'
              ? `${state.players[id].name} は地上へ戻された。`
              : `${state.players[id].name} は ${REALMS[effect.realm].nameJa} へ飛ばされた。`,
        });
      }
      return;
    }
    case 'gamble': {
      const win = nextRandom(state) < effect.chance;
      fx.push({ t: 'toast', text: win ? GAMBLE_WIN_TOAST : GAMBLE_LOSE_TOAST });
      for (const child of win ? effect.win : effect.lose) {
        applyEffect(data, state, fx, child, actor, targetId);
      }
      return;
    }
    case 'city_mod': {
      applyCityMod(data, state, fx, effect, actor);
      return;
    }
    case 'set_flag': {
      (state.eventFlags ??= {})[effect.flag] = effect.value;
      return;
    }
    default: {
      const never: never = effect;
      throw new Error(`unknown effect: ${JSON.stringify(never)}`);
    }
  }
}

function forceSell(
  data: GameData,
  state: GameState,
  fx: Fx[],
  playerId: number,
  industry: Industry | 'any',
  count: number,
  priceMult: number,
): void {
  const owned = ownedProperties(data, state, playerId)
    .filter((ref) => industry === 'any' || ref.property.industry === industry)
    .sort((a, b) => {
      const pa = currentPrice(data, state, a.property.id);
      const pb = currentPrice(data, state, b.property.id);
      return pa !== pb ? pa - pb : a.property.id.localeCompare(b.property.id);
    });
  for (const ref of owned.slice(0, Math.max(0, count))) {
    const amount = currentPrice(data, state, ref.property.id) * priceMult;
    delete state.owner[ref.property.id];
    state.players[playerId].cash += amount;
    fx.push({ t: 'sell', playerId, propertyId: ref.property.id, amount });
  }
}

function resolveMoveNode(
  data: GameData,
  state: GameState,
  playerId: number,
  to: string,
): string | null {
  const cities = data.cities;
  if (cities.length === 0) return null;
  const player = state.players[playerId];
  if (to === 'random_city') {
    return randomWorldCityNodeId(data, state);
  }
  if (to === 'nearest_port') {
    const ports = cities.filter((c) => c.realm === undefined && c.port);
    if (ports.length === 0) {
      const world = cities.filter((c) => c.realm === undefined);
      return world.length > 0 ? nodeForCity(data, world[0].id) : null;
    }
    const sorted = ports.slice().sort((a, b) => {
      const na = nodeForCity(data, a.id) ?? '';
      const nb = nodeForCity(data, b.id) ?? '';
      const da = shortestDistance(data, player.nodeId, na);
      const db = shortestDistance(data, player.nodeId, nb);
      return da !== db ? da - db : a.id.localeCompare(b.id);
    });
    return nodeForCity(data, sorted[0].id);
  }
  if (to === 'destination_near') {
    const destNode = nodeForCity(data, state.destination);
    if (!destNode) return null;
    const sorted = cities
      .filter((c) => c.realm === undefined)
      .slice()
      .sort((a, b) => {
      const na = nodeForCity(data, a.id) ?? '';
      const nb = nodeForCity(data, b.id) ?? '';
      const da = shortestDistance(data, destNode, na);
      const db = shortestDistance(data, destNode, nb);
      return da !== db ? da - db : a.id.localeCompare(b.id);
    });
    // 目的地の直前へは飛ばさない（ワープ禁止ルール）。近い順のまま、着地できる最初の都市へ。
    const allowed = sorted.filter((c) => {
      const node = nodeForCity(data, c.id);
      return node !== null && isWarpLandingAllowed(data, state, node);
    });
    const picked = allowed[0] ?? sorted[0];
    return picked ? nodeForCity(data, picked.id) : null;
  }
  const graph = getGraph(data);
  if (graph.nodes.has(to)) return to;
  const node = graph.cityNode.get(to);
  if (node) return node;
  // Unknown string: leave the player where they are rather than corrupting the state.
  return null;
}

function industryLabel(industry: Industry): string {
  const labels: Record<Industry, string> = {
    agri: '農林水産',
    food: '食品・飲食',
    tourism: '観光',
    industry: '工業',
    tech: 'IT・AI',
    finance: '金融',
    energy: '資源・エネルギー',
    shipping: '物流・海運',
    media: '娯楽・メディア',
  };
  return labels[industry];
}