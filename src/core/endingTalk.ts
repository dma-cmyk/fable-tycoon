// エンディング会話（決算パーティー）の純粋ビルダー。
//
// 入力は src/data/endingTalk.json（60 キャラ × 8 種 + ナレーション + 特別賞 + ペア掛け合い）と
// ゲーム終了時の PublicState / GameState。ここでは DOM も音声も触らないので、ローカル・オンラインの
// 全クライアントが同じ state から同じ台本を組み立てられる。乱数は state.rng ではなく、公開 state
// だけから作る決定的なハッシュ（seed）を使う — オンラインで rng を配らずに済む。
//
// しゃべる順番（報告書 135 の構成）:
//   開幕 → 最下位 → 3位 → 2位 → 最下位への反応 → 特別賞（最大2件）→ ペア掛け合い（最大1組）
//   → 優勝者導入 → 優勝宣言 → 優勝者への反応（全員）→ 締めの一言（全員）→ 閉幕

import type { GameData, StateView } from './types';
import { monopolises, netWorth } from './economy';
import endingTalkJson from '../data/endingTalk.json';

export type EndingLineKind =
  | 'open'
  | 'rank'
  | 'toLast'
  | 'awardIntro'
  | 'awardNarration'
  | 'awardLine'
  | 'pair'
  | 'winnerIntro'
  | 'winner'
  | 'toWinner'
  | 'farewell'
  | 'close';

export type EndingSpeaker = 'narrator' | { seat: number; characterId: string };

export interface EndingLine {
  speaker: EndingSpeaker;
  /** Voice manifest key: `narrator` or `char:<characterId>`. */
  voiceKey: string;
  text: string;
  kind: EndingLineKind;
  /** 1-based final rank of the player this line belongs to (rank / winner / award lines). */
  rank?: number;
  /** 特別賞の発表・受賞ラインに付く見出し（新聞の見出しカード用）。 */
  award?: { id: string; title: string };
}

// ---------------------------------------------------------------- data shape

/** endingTalk.json の 1 キャラ分。全員が 8 つのキーを持つ（validate-data.mjs が検査する）。 */
export interface EndingTalkCharacterLines {
  rank1: string;
  rank2: string;
  rank3: string;
  rankLast: string;
  award: string;
  toWinner: string;
  toLast: string;
  farewell: string;
}

export interface EndingTalkPairLine {
  who: string; // 'a' | 'b'
  text: string;
}

export interface EndingTalkPair {
  a: string;
  b: string;
  lines: EndingTalkPairLine[];
}

export interface EndingTalkAward {
  id: string;
  title: string;
  narration: string;
}

export interface EndingTalkData {
  version: number;
  narration: {
    open: string[];
    awardIntro: string;
    winnerIntro: string[];
    close: string[];
  };
  awards: EndingTalkAward[];
  pairs: EndingTalkPair[];
  characters: Record<string, EndingTalkCharacterLines>;
}

// ---------------------------------------------------------------- awards

export type AwardId = 'landlord' | 'monopolist' | 'comeback' | 'rocket' | 'crash' | 'steady';

/** Fixed priority order; the first two clear, non-champion winners are used. */
const AWARD_ORDER: readonly AwardId[] = ['landlord', 'monopolist', 'comeback', 'rocket', 'crash', 'steady'];

/** 賞の候補。value は「大きいほど受賞に近い」向きに正規化してある（steady は符号反転）。 */
interface AwardCandidate {
  id: string;
  winnerId: number;
  value: number;
}

interface AwardMetric {
  id: AwardId;
  /** Player-id indexed metric (higher = better for this award). */
  values: number[];
  /** Required gap over the runner-up (absolute, in the metric's unit). */
  minGap: number;
  /** Minimum value to be eligible (e.g. at least one property, at least one rank climbed). */
  minValue: number;
}

/** FNV-1a over UTF-16 code units + avalanche, identical in browser and Node. */
function hash32(key: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x7feb352d) >>> 0;
  hash ^= hash >>> 15;
  hash = Math.imul(hash, 0x846ca68b) >>> 0;
  hash ^= hash >>> 16;
  return hash >>> 0;
}

function variantIndex(length: number, seed: number, salt: string): number {
  if (length <= 1) return 0;
  return hash32(`${seed >>> 0}:${salt}`) % length;
}

/**
 * Presentation-only seed from the public final state. No rng, no hidden inputs: every online
 * client that received the same PublicState picks the same narration variants and the same pair.
 */
export function endingSeed(state: StateView, ranking: readonly number[]): number {
  const players = state.players
    .map((player) => `${player.id}:${player.characterId}:${Math.round(player.cash)}`)
    .join(',');
  const owners = Object.keys(state.owner)
    .sort()
    .map((propertyId) => `${propertyId}=${state.owner[propertyId]}`)
    .join(',');
  return hash32(
    [
      players,
      owners,
      ranking.join(','),
      `${state.config.years}:${state.year}:${state.month}:${state.round}`,
    ].join('|'),
  );
}

/** 0-based place of every sample, dense ranking (ties share a place). */
function rankSnapshot(totals: readonly number[], playerCount: number): number[] {
  const values = Array.from({ length: playerCount }, (_, id) => totals[id] ?? 0);
  return values.map((value) => values.filter((other) => other > value).length);
}

/**
 * One-year samples per player. assetHistory has one entry per month (and one at each year-end), so
 * `length / year` is the number of samples in a year; thinning (ASSET_HISTORY_CAP) divides both
 * sides equally, which keeps the estimate usable for very long games.
 */
function samplesPerYear(state: StateView): number {
  const length = state.assetHistory.length;
  if (length === 0) return 1;
  const years = Math.max(1, state.year);
  return Math.max(1, Math.min(length, Math.round(length / years)));
}

interface YearlyStats {
  /** Rolling one-year deltas (absolute, 億). Short games use the whole recorded span. */
  deltas: number[][];
  /** Growth rates (delta / max(1, |start|)) for the same windows. */
  rates: number[][];
}

function yearlyStats(state: StateView): YearlyStats | null {
  const history = state.assetHistory;
  // One year of samples, or the whole recorded span when the game is shorter than a year.
  const window = Math.min(history.length - 1, samplesPerYear(state));
  if (window < 1) return null;
  const playerCount = state.players.length;
  const deltas: number[][] = Array.from({ length: playerCount }, () => []);
  const rates: number[][] = Array.from({ length: playerCount }, () => []);
  for (let i = window; i < history.length; i += 1) {
    for (let id = 0; id < playerCount; id += 1) {
      const before = history[i - window][id] ?? 0;
      const after = history[i][id] ?? 0;
      deltas[id].push(after - before);
      rates[id].push((after - before) / Math.max(1, Math.abs(before)));
    }
  }
  return { deltas, rates };
}

function variance(values: readonly number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  return values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length;
}

function awardMetrics(
  data: GameData,
  state: StateView,
  finalRank: Map<number, number>,
): AwardMetric[] {
  const players = state.players;
  const count = players.length;
  const owned: number[] = Array.from({ length: count }, () => 0);
  for (const owner of Object.values(state.owner)) {
    if (owner >= 0 && owner < count) owned[owner] += 1;
  }
  const monopolies: number[] = Array.from({ length: count }, () => 0);
  for (const city of data.cities) {
    for (let id = 0; id < count; id += 1) {
      if (monopolises(data, state, id, city.id)) monopolies[id] += 1;
    }
  }

  // comeback: worst dense place in the recorded mid-game minus the final place.
  const comeback: number[] = Array.from({ length: count }, () => 0);
  if (state.assetHistory.length >= 2) {
    const worst: number[] = Array.from({ length: count }, (_, id) => finalRank.get(id) ?? 0);
    for (const snapshot of state.assetHistory) {
      const places = rankSnapshot(snapshot, count);
      for (let id = 0; id < count; id += 1) worst[id] = Math.max(worst[id], places[id] ?? 0);
    }
    for (let id = 0; id < count; id += 1) comeback[id] = worst[id] - (finalRank.get(id) ?? 0);
  }

  const stats = yearlyStats(state);
  const rocket: number[] = Array.from({ length: count }, () => 0);
  const crash: number[] = Array.from({ length: count }, () => 0);
  // steady stores negative variance-ish so larger is better; Infinity-free.
  const steady: number[] = Array.from({ length: count }, () => -Infinity);
  if (stats) {
    for (let id = 0; id < count; id += 1) {
      const deltas = stats.deltas[id];
      if (deltas.length > 0) {
        rocket[id] = Math.max(...deltas, 0);
        crash[id] = Math.max(...deltas.map((delta) => -delta), 0);
      }
      const rates = stats.rates[id];
      // 年次の伸びが 3 サンプル未満では「安定」を語れない（1 本なら分散 0 で全員同点になる）。
      if (rates.length >= 3) {
        const mean = rates.reduce((sum, rate) => sum + rate, 0) / rates.length;
        // 資産が増えていない人は「堅実に伸びた」ではない。
        steady[id] = mean > 0 ? -Math.sqrt(variance(rates)) : -Infinity;
      }
    }
  }

  return [
    { id: 'landlord', values: owned, minGap: 1, minValue: 1 },
    { id: 'monopolist', values: monopolies, minGap: 1, minValue: 1 },
    { id: 'comeback', values: comeback, minGap: 1, minValue: 1 },
    { id: 'rocket', values: rocket, minGap: 5, minValue: 5 },
    { id: 'crash', values: crash, minGap: 5, minValue: 5 },
    // 標準偏差の差。0.05 未満は「同じくらい堅い」とみなして賞を出さない。
    { id: 'steady', values: steady, minGap: 0.05, minValue: -1 },
  ];
}

/** Top player of `metric` when the award is unambiguous; null on a tie or a thin margin. */
function clearAwardWinner(metric: AwardMetric): AwardCandidate | null {
  const ranked = metric.values
    .map((value, playerId) => ({ playerId, value }))
    .sort((a, b) => (b.value !== a.value ? b.value - a.value : a.playerId - b.playerId));
  const top = ranked[0];
  if (!top || !Number.isFinite(top.value)) return null;
  if (top.value < metric.minValue) return null;
  const second = ranked[1];
  if (!second || !Number.isFinite(second.value)) return null;
  const gap = top.value - second.value;
  if (gap <= 0) return null; // exact tie (or a tie broken only by seat order)
  // Money-like awards need a proportional margin so a 5億 difference on a 10,000億 board is not
  // treated as a runaway win. Count-based awards use their absolute gap.
  const required =
    metric.id === 'rocket' || metric.id === 'crash'
      ? Math.max(metric.minGap, Math.abs(top.value) * 0.1)
      : metric.minGap;
  if (gap < required) return null;
  return { id: metric.id, winnerId: top.playerId, value: top.value };
}

/**
 * Choose at most two awards. Non-champion recipients are preferred so the winner's own spotlight
 * stays distinct; a champion-only award is used only when no non-champion award has a clear
 * winner (e.g. a 2-player game). Two awards never share a recipient. The award order is fixed,
 * so the choice is deterministic.
 */
function selectAwards(
  metrics: readonly AwardMetric[],
  championId: number,
): AwardCandidate[] {
  const order = new Map(AWARD_ORDER.map((id, index) => [id, index]));
  const clear = metrics
    .map(clearAwardWinner)
    .filter((candidate): candidate is AwardCandidate => candidate !== null)
    .sort((a, b) => (order.get(a.id as AwardId) ?? 99) - (order.get(b.id as AwardId) ?? 99));

  const pick = (allowChampion: boolean): AwardCandidate[] => {
    const picked: AwardCandidate[] = [];
    const recipients = new Set<number>();
    for (const candidate of clear) {
      if (picked.length >= 2) break;
      if (!allowChampion && candidate.winnerId === championId) continue;
      if (recipients.has(candidate.winnerId)) continue;
      picked.push(candidate);
      recipients.add(candidate.winnerId);
    }
    return picked;
  };
  const preferred = pick(false);
  return preferred.length > 0 ? preferred : pick(true);
}

// ---------------------------------------------------------------- builder

interface FlowContext {
  data: GameData;
  state: StateView;
  talk: EndingTalkData;
  ranking: number[];
  seed: number;
}

function narrator(text: string, kind: EndingLineKind, extra: Partial<EndingLine> = {}): EndingLine {
  return { speaker: 'narrator', voiceKey: 'narrator', text, kind, ...extra };
}

function characterLine(
  characterId: string,
  seat: number,
  text: string,
  kind: EndingLineKind,
  extra: Partial<EndingLine> = {},
): EndingLine {
  return {
    speaker: { seat, characterId },
    voiceKey: `char:${characterId}`,
    text,
    kind,
    ...extra,
  };
}

function linesFor(ctx: FlowContext, playerId: number, key: keyof EndingTalkCharacterLines): string | null {
  const player = ctx.state.players[playerId];
  if (!player) return null;
  const text = ctx.talk.characters[player.characterId]?.[key];
  return typeof text === 'string' && text.length > 0 ? text : null;
}

function rankKey(rank: number, playerCount: number): keyof EndingTalkCharacterLines | null {
  if (rank === 1) return 'rank1';
  if (rank === playerCount) return 'rankLast';
  if (rank === 2) return 'rank2';
  if (rank === 3 && playerCount >= 4) return 'rank3';
  return null;
}

function finalRanking(data: GameData, state: StateView): number[] {
  if (state.phase.t === 'game_over') return [...state.phase.ranking];
  return [...state.players]
    .sort((a, b) => {
      const difference = netWorth(data, state, b.id) - netWorth(data, state, a.id);
      return difference !== 0 ? difference : a.id - b.id;
    })
    .map((player) => player.id);
}

/** The checked-in ending script data (60 characters, 6 awards, 36 pairs, narration). */
export const ENDING_TALK = endingTalkJson as EndingTalkData;

export function buildEndingTalk(
  data: GameData,
  state: StateView,
  talk: EndingTalkData = ENDING_TALK,
): EndingLine[] {
  const ranking = finalRanking(data, state);
  const playerCount = state.players.length;
  const seed = endingSeed(state, ranking);
  const ctx: FlowContext = { data, state, talk, ranking, seed };
  const finalRank = new Map(ranking.map((playerId, index) => [playerId, index]));
  const lines: EndingLine[] = [];

  // 1. 開幕ナレーション
  const open = talk.narration.open;
  if (open.length > 0) lines.push(narrator(open[variantIndex(open.length, seed, 'open')], 'open'));

  // 2. 最下位 → 3位 → 2位
  const rankLines: { rank: number; playerId: number; kind: 'rank' }[] = [];
  for (let rank = playerCount; rank >= 2; rank -= 1) {
    const playerId = ranking[rank - 1];
    if (playerId === undefined) continue;
    const key = rankKey(rank, playerCount);
    if (!key) continue;
    const text = linesFor(ctx, playerId, key);
    if (!text) continue;
    rankLines.push({ rank, playerId, kind: 'rank' });
    lines.push(characterLine(state.players[playerId].characterId, playerId, text, 'rank', { rank }));
  }

  // 3. 最下位への反応（1人だけ）。直上の順位の人が声をかける。
  if (playerCount >= 2) {
    const lastId = ranking[ranking.length - 1];
    const reactorId = ranking[playerCount - 2];
    if (reactorId !== undefined && reactorId !== lastId) {
      const text = linesFor(ctx, reactorId, 'toLast');
      if (text) {
        lines.push(
          characterLine(state.players[reactorId].characterId, reactorId, text, 'toLast', {
            rank: (finalRank.get(reactorId) ?? 0) + 1,
          }),
        );
      }
    }
  }

  // 4. 特別賞（最大 2 件）。ナレーション → 受賞者の award 台詞。
  const metrics = awardMetrics(data, state, finalRank);
  const championId = ranking[0] ?? 0;
  const awards = selectAwards(metrics, championId);
  if (awards.length > 0 && talk.narration.awardIntro) {
    lines.push(narrator(talk.narration.awardIntro, 'awardIntro'));
    for (const candidate of awards) {
      const award = talk.awards.find((entry) => entry.id === candidate.id);
      if (!award) continue;
      const awardRef = { id: award.id, title: award.title };
      lines.push(narrator(award.narration, 'awardNarration', { award: awardRef }));
      const text = linesFor(ctx, candidate.winnerId, 'award');
      if (text) {
        lines.push(
          characterLine(state.players[candidate.winnerId].characterId, candidate.winnerId, text, 'awardLine', {
            rank: (finalRank.get(candidate.winnerId) ?? 0) + 1,
            award: awardRef,
          }),
        );
      }
    }
  }

  // 5. ペア掛け合い（最大 1 組）。両方が参加している組だけ。
  const presentPairs = talk.pairs.filter((pair) => {
    const a = state.players.find((player) => player.characterId === pair.a);
    const b = state.players.find((player) => player.characterId === pair.b);
    return a !== undefined && b !== undefined && a.id !== b.id && pair.lines.length > 0;
  });
  if (presentPairs.length > 0) {
    const pair = presentPairs[variantIndex(presentPairs.length, seed, 'pair')];
    const seatA = state.players.find((player) => player.characterId === pair.a)?.id ?? -1;
    const seatB = state.players.find((player) => player.characterId === pair.b)?.id ?? -1;
    for (const line of pair.lines) {
      const seat = line.who === 'b' ? seatB : seatA;
      const characterId = line.who === 'b' ? pair.b : pair.a;
      if (seat < 0) continue;
      if (typeof line.text !== 'string' || line.text.length === 0) continue;
      lines.push(characterLine(characterId, seat, line.text, 'pair'));
    }
  }

  // 6. 優勝者
  const winnerId = ranking[0];
  if (winnerId !== undefined) {
    const intro = talk.narration.winnerIntro;
    if (intro.length > 0) lines.push(narrator(intro[variantIndex(intro.length, seed, 'winnerIntro')], 'winnerIntro'));
    const text = linesFor(ctx, winnerId, 'rank1');
    if (text) lines.push(characterLine(state.players[winnerId].characterId, winnerId, text, 'winner', { rank: 1 }));
  }

  // 7. 優勝者への反応（2位 → 最下位の順、優勝者以外の全員）
  for (let index = 1; index < ranking.length; index += 1) {
    const playerId = ranking[index];
    const text = linesFor(ctx, playerId, 'toWinner');
    if (!text) continue;
    lines.push(
      characterLine(state.players[playerId].characterId, playerId, text, 'toWinner', {
        rank: (finalRank.get(playerId) ?? 0) + 1,
      }),
    );
  }

  // 8. 締めの一言（最下位 → 優勝者の順、全員）
  for (let index = ranking.length - 1; index >= 0; index -= 1) {
    const playerId = ranking[index];
    const text = linesFor(ctx, playerId, 'farewell');
    if (!text) continue;
    lines.push(
      characterLine(state.players[playerId].characterId, playerId, text, 'farewell', {
        rank: (finalRank.get(playerId) ?? 0) + 1,
      }),
    );
  }

  // 9. 閉幕ナレーション
  const close = talk.narration.close;
  if (close.length > 0) lines.push(narrator(close[variantIndex(close.length, seed, 'close')], 'close'));

  return lines;
}