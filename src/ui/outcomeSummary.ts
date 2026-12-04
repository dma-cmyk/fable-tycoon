// 固有技・イベントの「結果のまとめ」。
//
// 表示専用。入力は「演出の直前の公開状態」「演出後の公開状態」「その演出が実際に発行した fx」
// だけで、技や記事の説明文は読まない。そのため、説明と結果が食い違うことはない。
//
// お金は fx の実額（cash の delta）をプレイヤーごとに合計する。物件は owner の前後差、
// 休みは skip 効果の toast と skipTurns の増分、移動は warp fx、倍率は industry /
// city_mod fx から作る。決算や手番送りの fx は呼び出し側が渡す前に切り落とす
// （GameScreen の showOutcome）。

import type { Fx, Industry, PublicState } from '../core/types';
import type { FxPacingLevel } from '../core/fxPacing';
import { formatDelta } from '../core/formatMoney';
import {
  cardsById,
  citiesById,
  displayPlayerName,
  INDUSTRY_JA,
  nodeLabel,
  propertiesById,
} from './format';

export type OutcomeTone = 'gain' | 'loss' | 'neutral';

export interface OutcomeLine {
  kind: 'cash' | 'property' | 'card' | 'skip' | 'rest' | 'move' | 'industry' | 'city' | 'price' | 'piper' | 'none';
  text: string;
  tone: OutcomeTone;
  /** 揺れ・浮き文字・カメラの対象になるマス。 */
  nodeIds: string[];
  playerId?: number;
  delta?: number;
  cityId?: string;
  propertyId?: string;
  cardId?: string;
  industry?: Industry;
  mult?: number;
  years?: number;
  /** 休みの回数（skip 行だけ）。 */
  turns?: number;
}

export interface OutcomeSummary {
  title: string;
  actorId: number;
  playerCount: number;
  lines: OutcomeLine[];
}

export interface OutcomeSource {
  kind: 'skill' | 'event';
  /** 技名 / イベント見出し。 */
  title: string;
  actorId: number;
}

export interface OutcomeOptions {
  /** ローカル端末の席。この席は「あなた」と書く。 */
  myPlayerIds?: readonly number[];
}

/** 倍率の表示。1.40 → 1.4、1.00 → 1。 */
export function formatMultiplier(mult: number): string {
  return String(Math.round(mult * 100) / 100);
}

/**
 * 結果の帯を出しておく時間（画面表示用）。テンポと再生速度だけで決まる純関数。
 * 速いテンポほど短く、CPU の小さな固有技はさらに短い。
 */
export function outcomeHoldMs(
  level: FxPacingLevel | undefined,
  compact: boolean,
  speed: number,
  backlog = 0,
): number {
  const base = compact ? 900 : level === 'brisk' ? 1400 : level === 'calm' || level === 'step' ? 2800 : 2000;
  // 4x 以上の早送り中は、結果の帯を「読む」時間ではなく「見えたことが分かる」時間にする。
  // 1 回 1 秒でも、イベント/固有技が 20 回あれば 20 秒になり、8x の対局では待ちが目立つ。
  // 350ms あれば帯の 2 行は認識でき、次の演出とも重ならない。
  const fastForward = speed >= 4;
  const ms = fastForward
    ? 350
    : Math.max(700, Math.round(base / Math.min(2, Math.max(1, speed))));
  if (backlog > 0) return Math.min(ms, fastForward ? 350 : 900);
  return ms;
}

/** 帯の1行に収まるかの目安。日本語1文字=1、ASCII=0.55。 */
export function outcomeTextUnits(text: string): number {
  let units = 0;
  for (const char of text) units += /[\x00-\x7f]/.test(char) ? 0.55 : 1;
  return Math.round(units * 10) / 10;
}

interface StripSegment {
  text: string;
  priority: number;
}

function shortText(line: OutcomeLine): string {
  const head = /^(.+?)が /.exec(line.text)?.[1] ?? '';
  if (line.kind === 'property') {
    const city = line.cityId ? citiesById.get(line.cityId)?.nameJa : undefined;
    return `${head} ${city ?? ''}の物件`.trim();
  }
  if (line.kind === 'card') return `${head} カード`.trim();
  if (line.kind === 'industry' && line.industry) {
    return `${INDUSTRY_JA[line.industry]} ×${formatMultiplier(line.mult ?? 1)}`;
  }
  if (line.kind === 'city' && line.cityId) {
    return `${citiesById.get(line.cityId)?.nameJa ?? line.cityId} ×${formatMultiplier(line.mult ?? 1)}`;
  }
  if (line.kind === 'price' && line.industry) {
    return `${INDUSTRY_JA[line.industry]} 価格×${formatMultiplier(line.mult ?? 1)}`;
  }
  return line.text;
}

function cashSegments(summary: OutcomeSummary, maxUnits: number): StripSegment[] {
  const cash = summary.lines.filter(
    (line): line is OutcomeLine & { delta: number } => line.kind === 'cash' && line.delta !== undefined,
  );
  if (cash.length === 0) return [];
  const byDelta = new Map<number, typeof cash>();
  for (const line of cash) {
    const key = Math.round(line.delta);
    const group = byDelta.get(key) ?? [];
    group.push(line);
    byDelta.set(key, group);
  }
  if (byDelta.size === 1) {
    const line = cash[0];
    const delta = formatDelta(line.delta);
    if (cash.length === summary.playerCount) return [{ text: `全員 ${delta}`, priority: 0 }];
    if (cash.length === 1) return [{ text: line.text, priority: 0 }];
    return [{ text: `${cash.length}人 ${delta}`, priority: 0 }];
  }
  const out: StripSegment[] = [];
  const self = cash.find((line) => line.text.startsWith('あなた '));
  if (self) out.push({ text: self.text, priority: 0 });
  const others = cash.filter((line) => line !== self);
  const otherGroups = new Map<number, typeof cash>();
  for (const line of others) {
    const key = Math.round(line.delta);
    const group = otherGroups.get(key) ?? [];
    group.push(line);
    otherGroups.set(key, group);
  }
  for (const [delta, group] of otherGroups) {
    const text = group.length === 1 ? group[0].text : `ほか${group.length}人 ${formatDelta(delta)}`;
    out.push({ text: outcomeTextUnits(text) <= maxUnits ? text : `ほか${group.length}人 ${formatDelta(delta)}`, priority: 0 });
  }
  return out;
}

/**
 * 380×675 の2行に収めるための帯の行。詳細は summary.lines とターンのまとめに残す。
 * 収まらないときは優先度の低い種類から落とし、落とした数を「ほかN件」で示す。
 * 落とす順: 移動 → 取り立て屋 → 倍率 → カード → 物件 → 休み（お金は落とさない）。
 */
export function compactOutcomeStrip(
  summary: OutcomeSummary,
  maxUnitsPerLine = 30,
  maxLines = 2,
): string[] {
  const segments: StripSegment[] = [
    ...cashSegments(summary, maxUnitsPerLine),
  ];
  const property = summary.lines.filter((line) => line.kind === 'property');
  if (property.length === 1) {
    const line = property[0];
    segments.push({
      text: outcomeTextUnits(line.text) <= maxUnitsPerLine ? line.text : shortText(line),
      priority: 2,
    });
  } else if (property.length > 1) {
    segments.push({ text: `物件${property.length}件`, priority: 2 });
  }
  const cards = summary.lines.filter((line) => line.kind === 'card');
  if (cards.length === 1) {
    const line = cards[0];
    segments.push({
      text: outcomeTextUnits(line.text) <= maxUnitsPerLine ? line.text : shortText(line),
      priority: 3,
    });
  } else if (cards.length > 1) {
    segments.push({ text: `カード${cards.length}枚`, priority: 3 });
  }
  const rests = summary.lines.filter((line) => line.kind === 'skip' || line.kind === 'rest');
  if (rests.length > 0) {
    const groups = new Map<string, number>();
    for (const line of rests) groups.set(line.text, (groups.get(line.text) ?? 0) + 1);
    for (const [text, count] of groups) {
      segments.push({
        text: count > 1 ? `${count}人 ${text.replace(/^.+?は /, '')}` : text,
        priority: 1,
      });
    }
  }
  for (const line of summary.lines) {
    if (line.kind === 'industry' || line.kind === 'city' || line.kind === 'price') {
      segments.push({ text: shortText(line), priority: 4 });
    }
  }
  for (const line of summary.lines) {
    if (line.kind === 'piper') segments.push({ text: line.text, priority: 5 });
    else if (line.kind === 'move') segments.push({ text: line.text, priority: 6 });
    else if (line.kind === 'none') segments.push({ text: line.text, priority: 1 });
  }

  const pack = (pool: StripSegment[]): { lines: string[]; overflow: StripSegment[] } => {
    const lines: string[] = [];
    const overflow: StripSegment[] = [];
    for (const segment of pool) {
      if (outcomeTextUnits(segment.text) > maxUnitsPerLine) {
        overflow.push(segment);
        continue;
      }
      const last = lines.length - 1;
      const candidate = last >= 0 ? `${lines[last]} ／ ${segment.text}` : segment.text;
      if (last >= 0 && outcomeTextUnits(candidate) <= maxUnitsPerLine) {
        lines[last] = candidate;
      } else if (lines.length < maxLines) {
        lines.push(segment.text);
      } else {
        overflow.push(segment);
      }
    }
    return { lines, overflow };
  };

  let pool = [...segments].sort((a, b) => a.priority - b.priority);
  let omitted = 0;
  for (let guard = 0; guard < segments.length + 1; guard += 1) {
    const packed = pack(pool);
    if (packed.overflow.length === 0) {
      if (omitted > 0) {
        const suffix = `ほか${omitted}件`;
        const last = packed.lines.length - 1;
        if (last >= 0 && outcomeTextUnits(`${packed.lines[last]} ／ ${suffix}`) <= maxUnitsPerLine) {
          packed.lines[last] = `${packed.lines[last]} ／ ${suffix}`;
        }
      }
      return packed.lines;
    }
    // あふれた中で優先度が最も低いもの（数字が大きい）を落とす。お金は落とさない。
    const drop = packed.overflow
      .filter((segment) => segment.priority > 0)
      .sort((a, b) => b.priority - a.priority)[0];
    if (!drop) break;
    const index = pool.indexOf(drop);
    if (index < 0) break;
    pool.splice(index, 1);
    omitted += 1;
  }
  // 最後の安全網: お金と休みだけを詰める。
  const fallback = pack(pool.filter((segment) => segment.priority <= 1));
  if (omitted > 0) fallback.lines.push(`ほか${omitted}件`);
  return fallback.lines.slice(0, maxLines);
}

function nameOf(state: PublicState, playerId: number, mine: ReadonlySet<number>): string {
  const player = state.players[playerId];
  if (!player) return `プレイヤー${playerId + 1}`;
  if (mine.has(playerId)) return 'あなた';
  return displayPlayerName(player);
}

function pushCash(
  lines: OutcomeLine[],
  state: PublicState,
  mine: ReadonlySet<number>,
  totals: Map<number, number>,
): void {
  // 自分の金額を先に、そのあと席順。金額の大きい順にすると誰が主役か読みにくい。
  const order = [...state.players]
    .map((player) => player.id)
    .sort((a, b) => Number(mine.has(b)) - Number(mine.has(a)) || a - b);
  for (const playerId of order) {
    const delta = totals.get(playerId);
    if (delta === undefined || Math.round(delta) === 0) continue;
    const player = state.players[playerId];
    const nodeId = player?.nodeId ?? '';
    lines.push({
      kind: 'cash',
      text: `${nameOf(state, playerId, mine)} ${formatDelta(delta)}`,
      tone: delta > 0 ? 'gain' : delta < 0 ? 'loss' : 'neutral',
      nodeIds: nodeId ? [nodeId] : [],
      playerId,
      delta,
    });
  }
}

function propertyChangeLine(
  state: PublicState,
  mine: ReadonlySet<number>,
  propertyId: string,
  beforeOwner: number | undefined,
  afterOwner: number | undefined,
): OutcomeLine | null {
  const ref = propertiesById.get(propertyId);
  const cityName = ref?.city.nameJa ?? 'どこか';
  const propertyName = ref?.property.name ?? propertyId;
  const label = `${cityName}の「${propertyName}」`;
  const cityId = ref?.city.id;
  const nodeId = cityId ? `c:${cityId}` : '';
  if (afterOwner === undefined) {
    if (beforeOwner === undefined) return null;
    return {
      kind: 'property',
      text: `${nameOf(state, beforeOwner, mine)}が ${label}を手放した`,
      tone: 'loss',
      nodeIds: nodeId ? [nodeId] : [],
      playerId: beforeOwner,
      cityId,
      propertyId,
    };
  }
  if (beforeOwner === afterOwner) return null;
  if (beforeOwner === undefined) {
    return {
      kind: 'property',
      text: `${nameOf(state, afterOwner, mine)}が ${label}を獲得`,
      tone: 'gain',
      nodeIds: nodeId ? [nodeId] : [],
      playerId: afterOwner,
      cityId,
      propertyId,
    };
  }
  return {
    kind: 'property',
    text: `${label}が ${nameOf(state, beforeOwner, mine)}から ${nameOf(state, afterOwner, mine)}へ`,
    tone: 'gain',
    nodeIds: nodeId ? [nodeId] : [],
    playerId: afterOwner,
    cityId,
    propertyId,
  };
}

function propertyLinesFromFx(
  state: PublicState,
  mine: ReadonlySet<number>,
  fx: readonly Fx[],
): OutcomeLine[] {
  const out: OutcomeLine[] = [];
  const seen = new Set<string>();
  for (const item of fx) {
    if (item.t === 'buy') {
      if (seen.has(item.propertyId)) continue;
      seen.add(item.propertyId);
      const line = propertyChangeLine(state, mine, item.propertyId, undefined, item.playerId);
      if (line) out.push(line);
    } else if (item.t === 'sell') {
      if (seen.has(item.propertyId)) continue;
      seen.add(item.propertyId);
      const line = propertyChangeLine(state, mine, item.propertyId, item.playerId, undefined);
      if (line) out.push(line);
    } else if (item.t === 'buyout') {
      if (seen.has(item.propertyId)) continue;
      seen.add(item.propertyId);
      const line = propertyChangeLine(state, mine, item.propertyId, item.fromId, item.playerId);
      if (line) out.push(line);
    }
  }
  return out;
}

function cardLines(
  state: PublicState,
  mine: ReadonlySet<number>,
  fx: readonly Fx[],
): OutcomeLine[] {
  const out: OutcomeLine[] = [];
  for (const item of fx) {
    if (item.t !== 'card_get') continue;
    const card = cardsById.get(item.cardId);
    const nodeId = state.players[item.playerId]?.nodeId ?? '';
    out.push({
      kind: 'card',
      text: `${nameOf(state, item.playerId, mine)}が カード「${card?.name ?? item.cardId}」を獲得`,
      tone: 'gain',
      nodeIds: nodeId ? [nodeId] : [],
      playerId: item.playerId,
      cardId: item.cardId,
    });
  }
  return out;
}

function skipLines(
  before: PublicState | null,
  after: PublicState,
  mine: ReadonlySet<number>,
  fx: readonly Fx[],
): OutcomeLine[] {
  const out: OutcomeLine[] = [];
  const seen = new Set<number>();
  // skip 効果は structured な fx を持たず、toast にだけ「N 回休みになった」と出る。
  // 手番送りが同じ update で休みを 1 回消化すると skipTurns の差は消えるので、
  // 実際に起きた効果は toast を優先して読む（表示専用の文言だが、効果そのものの記録）。
  for (const item of fx) {
    if (item.t !== 'toast') continue;
    const match = /^(.+?) は (\d+) 回休みになった。$/.exec(item.text);
    if (!match) continue;
    const player = after.players.find((entry) => entry.name === match[1]);
    if (!player || seen.has(player.id)) continue;
    seen.add(player.id);
    const turns = Number(match[2]);
    out.push({
      kind: 'skip',
      text: `${nameOf(after, player.id, mine)}は ${turns}回休み`,
      tone: 'loss',
      nodeIds: player.nodeId ? [player.nodeId] : [],
      playerId: player.id,
      turns,
    });
  }
  if (!before) return out;
  for (const player of after.players) {
    if (seen.has(player.id)) continue;
    const old = before.players[player.id]?.skipTurns ?? 0;
    const next = player.skipTurns ?? 0;
    if (next <= old) continue;
    const turns = next - old;
    out.push({
      kind: 'skip',
      text: `${nameOf(after, player.id, mine)}は ${turns}回休み`,
      tone: 'loss',
      nodeIds: player.nodeId ? [player.nodeId] : [],
      playerId: player.id,
      turns,
    });
  }
  return out;
}

function restLines(
  before: PublicState | null,
  after: PublicState,
  mine: ReadonlySet<number>,
  fx: readonly Fx[],
  source: OutcomeSource,
): OutcomeLine[] {
  const actor = after.players[source.actorId] ?? before?.players[source.actorId];
  if (!actor) return [];
  for (const item of fx) {
    if (item.t !== 'toast' && item.t !== 'say') continue;
    // piper_deal の「休む」は skipTurns を +1 して同じ更新で消費するため、
    // 前後の skipTurns は変わらない。効果の toast / 結果の say が唯一の記録。
    if (!/この手番を休んだ|1回休みです/.test(item.text)) continue;
    return [{
      kind: 'rest',
      text: `${nameOf(after, source.actorId, mine)}は この手番を休んだ`,
      tone: 'loss',
      nodeIds: actor.nodeId ? [actor.nodeId] : [],
      playerId: source.actorId,
    }];
  }
  if (before && after.current !== before.current && source.kind === 'event') {
    return [{
      kind: 'rest',
      text: `${nameOf(after, source.actorId, mine)}は この手番を終えた`,
      tone: 'loss',
      nodeIds: actor.nodeId ? [actor.nodeId] : [],
      playerId: source.actorId,
    }];
  }
  return [];
}

function moveLines(
  state: PublicState,
  mine: ReadonlySet<number>,
  fx: readonly Fx[],
): OutcomeLine[] {
  const out: OutcomeLine[] = [];
  const seen = new Set<number>();
  for (const item of fx) {
    if (item.t !== 'warp') continue;
    if (seen.has(item.playerId)) continue;
    seen.add(item.playerId);
    out.push({
      kind: 'move',
      text: `${nameOf(state, item.playerId, mine)}が ${nodeLabel(item.nodeId)}へ移動`,
      tone: 'neutral',
      nodeIds: [item.nodeId],
      playerId: item.playerId,
    });
  }
  return out;
}

function modifierLines(
  after: PublicState,
  fx: readonly Fx[],
): OutcomeLine[] {
  const out: OutcomeLine[] = [];
  for (const item of fx) {
    if (item.t === 'industry') {
      const mod = [...(after.industryMods ?? [])]
        .reverse()
        .find((entry) => entry.industry === item.industry && entry.label === item.label);
      const years = mod?.yearsLeft;
      const yearsText = years === undefined ? '' : `（${years}年・全員）`;
      // 業種の倍率は街そのものではないので、その業種の物件がある都市を印にする。
      // 誰かが持っている都市を先に、最大 6 都市。
      const cities = [...citiesById.values()].filter((city) =>
        city.properties.some((property) => property.industry === item.industry),
      );
      cities.sort((a, b) => {
        const ownedA = a.properties.filter(
          (property) => property.industry === item.industry && after.owner[property.id] !== undefined,
        ).length;
        const ownedB = b.properties.filter(
          (property) => property.industry === item.industry && after.owner[property.id] !== undefined,
        ).length;
        return ownedB - ownedA || a.id.localeCompare(b.id);
      });
      out.push({
        kind: 'industry',
        text: `${INDUSTRY_JA[item.industry]}の収益 ×${formatMultiplier(item.mult)}${yearsText}`,
        tone: item.mult >= 1 ? 'gain' : 'loss',
        nodeIds: cities.slice(0, 6).map((city) => `c:${city.id}`),
        industry: item.industry,
        mult: item.mult,
        years,
      });
    } else if (item.t === 'city_mod') {
      const city = citiesById.get(item.cityId);
      out.push({
        kind: 'city',
        text: `${city?.nameJa ?? item.cityId}の物件価格・収益 ×${formatMultiplier(item.mult)}（${item.years}年）`,
        tone: item.mult >= 1 ? 'gain' : 'loss',
        nodeIds: [`c:${item.cityId}`],
        cityId: item.cityId,
        mult: item.mult,
        years: item.years,
      });
    }
  }
  return out;
}

function priceLines(
  before: PublicState | null,
  after: PublicState,
  fx: readonly Fx[],
): OutcomeLine[] {
  const out: OutcomeLine[] = [];
  if (before) {
    const keys = new Set([...Object.keys(before.priceMod), ...Object.keys(after.priceMod)]);
    for (const key of keys) {
      const industry = key as Industry;
      const old = before.priceMod[industry] ?? 1;
      const next = after.priceMod[industry] ?? 1;
      if (Math.abs(next - old) < 1e-9) continue;
      const cities = [...citiesById.values()].filter((city) =>
        city.properties.some((property) => property.industry === industry),
      );
      out.push({
        kind: 'price',
        text: `${INDUSTRY_JA[industry]}の物件価格 ×${formatMultiplier(next)}`,
        tone: next >= old ? 'gain' : 'loss',
        nodeIds: cities.slice(0, 6).map((city) => `c:${city.id}`),
        industry,
        mult: next,
      });
    }
  } else {
    // replay では price_mod の構造化 fx が無いので、effect の toast から読む。
    for (const item of fx) {
      if (item.t !== 'toast') continue;
      const match = /^(.+)の物件価格が (-?\d+)% 変動した。$/.exec(item.text);
      if (!match) continue;
      const pct = Number(match[2]);
      out.push({
        kind: 'price',
        text: item.text,
        tone: pct >= 0 ? 'gain' : 'loss',
        nodeIds: [],
        mult: 1 + pct / 100,
      });
    }
  }
  return out;
}

function piperLines(
  before: PublicState | null,
  after: PublicState,
  mine: ReadonlySet<number>,
  fx: readonly Fx[],
): OutcomeLine[] {
  const out: OutcomeLine[] = [];
  const seen = new Set<number>();
  for (const item of fx) {
    if (item.t !== 'piper') continue;
    const key = item.holder ?? -1;
    if (seen.has(key)) continue;
    seen.add(key);
    if (item.holder === null) {
      out.push({
        kind: 'piper',
        text: '取り立て屋が去った',
        tone: 'gain',
        nodeIds: [],
      });
      continue;
    }
    const nodeId = after.players[item.holder]?.nodeId ?? '';
    const wasHolder = before?.piper.holder;
    if (wasHolder === item.holder) {
      out.push({
        kind: 'piper',
        text: `取り立て屋が強くなった（${nameOf(after, item.holder, mine)}）`,
        tone: 'loss',
        nodeIds: nodeId ? [nodeId] : [],
        playerId: item.holder,
      });
    } else {
      out.push({
        kind: 'piper',
        text: `${nameOf(after, item.holder, mine)}に 取り立て屋が憑いた`,
        tone: 'loss',
        nodeIds: nodeId ? [nodeId] : [],
        playerId: item.holder,
      });
    }
  }
  return out;
}

/**
 * 1 回の固有技 / イベント選択の結果を、短い行の配列にする。
 *
 * `fx` はその演出が実際に発行した fx だけを渡す（GameScreen が event_close より後や
 * 決算の cash を切り落とす）。`before` が無い（再接続の replay）ときは、状態差で分かる
 * 物件・休みは fx / 現在の skipTurns から作れる範囲だけにする。
 */
export function summarizeOutcome(
  before: PublicState | null,
  after: PublicState,
  fx: readonly Fx[],
  source: OutcomeSource,
  options: OutcomeOptions = {},
): OutcomeSummary {
  const mine = new Set(options.myPlayerIds ?? []);
  const cash = new Map<number, number>();
  for (const item of fx) {
    if (item.t !== 'cash') continue;
    // 決算は「手番送りの副作用」なので、技や記事の結果ではない。
    if (item.reason === '決算') continue;
    cash.set(item.playerId, (cash.get(item.playerId) ?? 0) + item.delta);
  }
  const lines: OutcomeLine[] = [];
  pushCash(lines, after, mine, cash);

  // 物件は前後の owner 差。replay（before 無し）だけ fx から復元する。
  if (before) {
    const ids = new Set([...Object.keys(before.owner), ...Object.keys(after.owner)]);
    for (const propertyId of ids) {
      if (before.owner[propertyId] === after.owner[propertyId]) continue;
      const line = propertyChangeLine(
        after,
        mine,
        propertyId,
        before.owner[propertyId],
        after.owner[propertyId],
      );
      if (line) lines.push(line);
    }
  } else {
    lines.push(...propertyLinesFromFx(after, mine, fx));
  }

  lines.push(...cardLines(after, mine, fx));
  lines.push(...skipLines(before, after, mine, fx));
  lines.push(...restLines(before, after, mine, fx, source));
  lines.push(...moveLines(after, mine, fx));
  lines.push(...modifierLines(after, fx));
  lines.push(...priceLines(before, after, fx));
  lines.push(...piperLines(before, after, mine, fx));

  if (lines.length === 0) {
    const actor = after.players[source.actorId];
    lines.push({
      kind: 'none',
      text: '対象がなく、効果はありませんでした',
      tone: 'neutral',
      nodeIds: actor?.nodeId ? [actor.nodeId] : [],
      playerId: source.actorId,
    });
  }

  return {
    title: `${source.title} の結果`,
    actorId: source.actorId,
    playerCount: after.players.length,
    lines,
  };
}
