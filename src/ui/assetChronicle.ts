/**
 * 資産推移の「年表」— 記録から出来事を選び、`assetHistory` の何番目（何月）に結びつけるか。
 *
 * 入力は `PublicState`（資産の履歴）と、その端末が受け取った `GameLog` の行だけ。通信も
 * エンジンも触らない。ログは端末ローカルで、セーブの再開・オンラインの途中参加・400 行の
 * 上限で欠けることがあるので、欠けた期間は `coverage` で示し、そこには出来事を作らない。
 * 総資産の大きな動きと順位の入れ替わりは履歴そのものから出す（ログが無くても嘘にならない）。
 */

import { ASSET_HISTORY_CAP, type PublicState } from '../core/engine';
import { formatDelta, formatOku } from '../core/formatMoney';
import type { GameLogEntry } from './gameLog';

export type ChronicleKind =
  | 'event'
  | 'monopoly'
  | 'buyout'
  | 'piper'
  | 'skill'
  | 'goal'
  | 'swing'
  | 'rank';

export const CHRONICLE_KINDS: readonly ChronicleKind[] = [
  'event',
  'monopoly',
  'buyout',
  'piper',
  'skill',
  'goal',
  'swing',
  'rank',
];

export const CHRONICLE_KIND_LABELS: Readonly<Record<ChronicleKind, string>> = {
  event: 'イベント',
  monopoly: '独占',
  buyout: '買収',
  piper: '取り立て屋',
  skill: '固有技',
  goal: '目的地',
  swing: '大変動',
  rank: '順位',
};

/** 年表の行とチャートの印に使う 1 文字（墨の刻印）。 */
export const CHRONICLE_KIND_GLYPHS: Readonly<Record<ChronicleKind, string>> = {
  event: '事',
  monopoly: '独',
  buyout: '買',
  piper: '取',
  skill: '技',
  goal: '到',
  swing: '動',
  rank: '位',
};

/** 年表の印の色（紙面の絵の具）。 */
export const CHRONICLE_KIND_COLORS: Readonly<Record<ChronicleKind, string>> = {
  event: 'var(--terra)',
  monopoly: 'var(--mustard-3)',
  buyout: 'var(--sea-2)',
  piper: 'var(--verm-2)',
  skill: 'var(--green-2)',
  goal: 'var(--mustard)',
  swing: 'var(--ink-3)',
  rank: 'var(--ink-0)',
};

const PRIORITY: Readonly<Record<ChronicleKind, number>> = {
  monopoly: 100,
  rank: 95,
  buyout: 90,
  event: 85,
  piper: 80,
  skill: 75,
  swing: 68,
  goal: 60,
};

export interface ChroniclePoint {
  index: number;
  /** `assetHistory` の点が閉じたラウンド（0 始まり。1 ラウンド = 1 か月）。 */
  round: number;
  year: number;
  month: number;
  totals: number[];
  /** 総資産の多い順のプレイヤー ID（同額は ID 順。エンジンの順位と同じ）。 */
  ranking: number[];
}

export interface ChronicleItem {
  id: string;
  kind: ChronicleKind;
  /** 絞り込み用。買収で独占が崩れた行は buyout と monopoly の両方に入る。 */
  tags: ChronicleKind[];
  round: number;
  year: number;
  month: number;
  pointIndex: number;
  title: string;
  detail: string[];
  playerIds: number[];
  /** ローカルの人間の席が関わった。 */
  mine: boolean;
  /** 同じ種類の中で選ぶときの大きさ（金額の絶対値など）。 */
  magnitude: number;
  priority: number;
}

export interface ChronicleCoverage {
  fromRound: number;
  fromLabel: string;
  missingBefore: boolean;
  truncated: boolean;
  note: string | null;
}

export interface Chronicle {
  points: ChroniclePoint[];
  items: ChronicleItem[];
  coverage: ChronicleCoverage;
}

export interface ChronicleCoverageInput {
  /** 最初に記録したラウンド（再開地点）。 */
  fromRound: number;
  /** その端末が最初から記録していない（セーブ再開・途中参加）。 */
  missingBefore: boolean;
  /** 年表の記録が上限を超えて間引かれた。 */
  truncated: boolean;
  /** 間引いた件数（表示の説明用）。 */
  dropped: number;
}

export interface BuildChronicleOptions {
  logTruncated?: boolean;
  /** `ChronicleLog` が持つ、ログの400行上限に影響されない記録の範囲。 */
  coverage?: ChronicleCoverageInput;
  nameOf?: (playerId: number) => string;
}

/**
 * 1 ラウンド = 1 か月（4 月始まり、翌 3 月で年度末）。`assetHistory` の点はこのラウンドの
 * 終わりに積まれる（`engine.ts` の `advanceTurn` / `settleYear`）。
 */
export function roundOfMonth(year: number, month: number): number {
  const safeMonth = Math.min(12, Math.max(1, Math.floor(month)));
  return (Math.max(1, Math.floor(year)) - 1) * 12 + (safeMonth >= 4 ? safeMonth - 4 : safeMonth + 8);
}

export function yearMonthOfRound(round: number): { year: number; month: number } {
  const r = Math.max(0, Math.floor(round));
  const offset = r % 12;
  return { year: Math.floor(r / 12) + 1, month: offset < 9 ? offset + 4 : offset - 8 };
}

export function monthLabel(year: number, month: number): string {
  return `${year}年目 ${month}月`;
}

export function roundLabel(round: number): string {
  const { year, month } = yearMonthOfRound(round);
  return monthLabel(year, month);
}

/**
 * `assetHistory` の各点が、どのラウンドの終わりの資産かを返す。エンジンは上限を超えると
 * 2 点おきに間引くので、同じ間引きをここでも行って元のラウンド番号を復元する。
 * 返り値の長さは `assetHistory.length` と同じになる（実際の履歴を正とする）。
 */
export function historyRoundLabels(totalRounds: number, historyLength: number): number[] {
  let labels: number[] = [];
  const pushes = Math.max(Math.floor(totalRounds), Math.floor(historyLength));
  for (let round = 0; round < pushes; round += 1) {
    labels.push(round);
    if (labels.length > ASSET_HISTORY_CAP) {
      const thinned: number[] = [];
      for (let i = 0; i < labels.length; i += 2) thinned.push(labels[i]);
      labels = thinned;
    }
  }
  const count = Math.max(0, Math.floor(historyLength));
  if (labels.length > count) return labels.slice(0, count);
  while (labels.length < count) labels.push((labels[labels.length - 1] ?? -1) + 1);
  return labels;
}

export function rankingOf(totals: readonly number[]): number[] {
  return totals
    .map((total, index) => ({ total, index }))
    .sort((a, b) => (b.total !== a.total ? b.total - a.total : a.index - b.index))
    .map((entry) => entry.index);
}

/** このラウンドが、間引き後のどの点に載っているか（載っていなければ次の点）。 */
export function pointIndexForRound(labels: readonly number[], round: number): number {
  if (labels.length === 0) return 0;
  const target = Math.max(0, Math.floor(round));
  let low = 0;
  let high = labels.length - 1;
  let found = labels.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (labels[mid] >= target) {
      found = mid;
      high = mid - 1;
    } else {
      low = mid + 1;
    }
  }
  return found;
}

export function buildChroniclePoints(state: PublicState): ChroniclePoint[] {
  const history = state.assetHistory;
  const labels = historyRoundLabels(state.round, history.length);
  return history.map((totals, index) => {
    const round = labels[index] ?? index;
    const { year, month } = yearMonthOfRound(round);
    return {
      index,
      round,
      year,
      month,
      totals: totals.slice(),
      ranking: rankingOf(totals),
    };
  });
}

/** 年表に載せる 1 行ずつ。ログの文面をそのまま使い、先頭のアイコンだけ落とす。 */
export function buildChronicle(
  state: PublicState,
  entries: readonly GameLogEntry[],
  localSeats: readonly number[],
  options: BuildChronicleOptions = {},
): Chronicle {
  const points = buildChroniclePoints(state);
  const labels = points.map((point) => point.round);
  const nameOf = options.nameOf ?? ((playerId: number) => state.players[playerId]?.name ?? `プレイヤー${playerId + 1}`);
  const seatSet = new Set(localSeats);
  const items: ChronicleItem[] = [];

  for (const entry of entries) {
    const kind = logItemKind(entry);
    if (!kind) continue;
    const round = roundOfMonth(entry.year, entry.month);
    const pointIndex = pointIndexForRound(labels, round);
    const { year, month } = yearMonthOfRound(round);
    const amounts = entry.amounts.map((amount) => `${amount.label} ${formatDelta(amount.delta)}`);
    const detail = [...entry.detail, ...amounts].filter((line, index, all) => line && all.indexOf(line) === index);
    const playerIds = uniqueNumbers([entry.actorId, ...entry.amounts.map((amount) => amount.playerId)]);
    const magnitude = entry.amounts.reduce((sum, amount) => sum + Math.abs(amount.delta), 0);
    items.push({
      id: `log-${entry.id}`,
      kind: kind.kind,
      tags: kind.tags,
      round,
      year,
      month,
      pointIndex,
      title: stripLeadingIcon(entry.text, entry.icon),
      detail,
      playerIds,
      mine: entry.mine,
      magnitude,
      priority: PRIORITY[kind.kind],
    });
  }

  for (const rank of rankItems(points, nameOf, seatSet)) items.push(rank);
  for (const swing of swingItems(points, nameOf, seatSet)) items.push(swing);

  items.sort((a, b) => (a.round !== b.round ? a.round - b.round : b.priority - a.priority));

  return {
    points,
    items,
    coverage: coverageOf(points, entries, options.logTruncated === true, options.coverage),
  };
}

interface ClassifiedLog {
  kind: ChronicleKind;
  tags: ChronicleKind[];
}

/** 年表に載せる種類か（`ChronicleLog` が保存する行の判定にも使う）。 */
export function isChronicleEntry(entry: GameLogEntry): boolean {
  return logItemKind(entry) !== null;
}

/** 間引きの優先度。低い種類から落とす。 */
export function chronicleEntryPriority(entry: GameLogEntry): number {
  const classified = logItemKind(entry);
  return classified ? PRIORITY[classified.kind] : 0;
}

function logItemKind(entry: GameLogEntry): ClassifiedLog | null {
  switch (entry.kind) {
    case 'event':
      return { kind: 'event', tags: ['event'] };
    case 'buyout': {
      // 買収で独占が崩れた行は、買収の色で描きつつ「独占」でも絞り込める。
      const tags: ChronicleKind[] = ['buyout'];
      if (entry.text.includes('独占')) tags.push('monopoly');
      return { kind: 'buyout', tags };
    }
    case 'buy':
      return entry.text.includes('独占') ? { kind: 'monopoly', tags: ['monopoly'] } : null;
    case 'piper':
      // 「〜のまま」は変化のない手番なので年表には載せない。
      return entry.text.includes('のまま') ? null : { kind: 'piper', tags: ['piper'] };
    case 'skill':
      return { kind: 'skill', tags: ['skill'] };
    case 'goal':
      return { kind: 'goal', tags: ['goal'] };
    default:
      return null;
  }
}

function stripLeadingIcon(text: string, icon: string): string {
  if (icon && text.startsWith(icon)) return text.slice(icon.length).trim();
  return text;
}

function uniqueNumbers(values: ReadonlyArray<number | null | undefined>): number[] {
  const out: number[] = [];
  for (const value of values) {
    if (value === null || value === undefined) continue;
    if (!out.includes(value)) out.push(value);
  }
  return out;
}

/** 首位交代（最大 10 件）と、3 位以内の顔ぶれの入れ替わり（最大 6 件）。 */
function rankItems(
  points: readonly ChroniclePoint[],
  nameOf: (playerId: number) => string,
  seats: ReadonlySet<number>,
): ChronicleItem[] {
  const leaders: ChronicleItem[] = [];
  const top3: ChronicleItem[] = [];
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1];
    const current = points[index];
    const oldLeader = previous.ranking[0];
    const newLeader = current.ranking[0];
    const { year, month } = yearMonthOfRound(current.round);
    if (newLeader !== undefined && oldLeader !== undefined && newLeader !== oldLeader) {
      const newTotal = current.totals[newLeader] ?? 0;
      const oldTotal = current.totals[oldLeader] ?? 0;
      leaders.push({
        id: `rank-lead-${current.round}-${newLeader}`,
        kind: 'rank',
        tags: ['rank'],
        round: current.round,
        year,
        month,
        pointIndex: index,
        title: `首位交代：${nameOf(oldLeader)} → ${nameOf(newLeader)}`,
        detail: [`${nameOf(newLeader)} ${formatOku(newTotal)}`, `${nameOf(oldLeader)} ${formatOku(oldTotal)}`],
        playerIds: [newLeader, oldLeader],
        mine: seats.has(newLeader) || seats.has(oldLeader),
        magnitude: Math.abs(newTotal - oldTotal),
        priority: PRIORITY.rank,
      });
      continue;
    }
    const oldTop = new Set(previous.ranking.slice(0, 3));
    const newTop = current.ranking.slice(0, 3);
    if (newTop.some((playerId) => !oldTop.has(playerId))) {
      top3.push({
        id: `rank-top3-${current.round}`,
        kind: 'rank',
        tags: ['rank'],
        round: current.round,
        year,
        month,
        pointIndex: index,
        title: '上位の入れ替わり',
        detail: newTop.map((playerId, rank) => `${rank + 1}位 ${nameOf(playerId)} ${formatOku(current.totals[playerId] ?? 0)}`),
        playerIds: newTop,
        mine: newTop.some((playerId) => seats.has(playerId)),
        magnitude: 0,
        priority: 70,
      });
    }
  }
  return [...capSpread(leaders, 10), ...capSpread(top3, 6)];
}

/** 多いときは等間隔に間引く（古い記録だけ・新しい記録だけに偏らせない）。 */
function capSpread(items: readonly ChronicleItem[], limit: number): ChronicleItem[] {
  if (items.length <= limit) return [...items];
  const out: ChronicleItem[] = [];
  for (let i = 0; i < limit; i += 1) out.push(items[Math.round((i * (items.length - 1)) / (limit - 1))]);
  return out;
}

/** 総資産が大きく動いた月（履歴の前の点との差）。ログが欠けていても出せる。 */
function swingItems(
  points: readonly ChroniclePoint[],
  nameOf: (playerId: number) => string,
  seats: ReadonlySet<number>,
): ChronicleItem[] {
  if (points.length < 2) return [];
  const maxTotal = Math.max(1, ...points.flatMap((point) => point.totals));
  const threshold = Math.max(1, maxTotal * 0.05);
  const candidates: Array<{ index: number; playerId: number; delta: number; total: number; round: number }> = [];
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1];
    const current = points[index];
    current.totals.forEach((total, playerId) => {
      const delta = total - (previous.totals[playerId] ?? 0);
      if (Math.abs(delta) >= threshold) candidates.push({ index, playerId, delta, total, round: current.round });
    });
  }
  candidates.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
  const perPlayer = new Map<number, number>();
  const picked: typeof candidates = [];
  for (const candidate of candidates) {
    const count = perPlayer.get(candidate.playerId) ?? 0;
    if (count >= 2) continue;
    perPlayer.set(candidate.playerId, count + 1);
    picked.push(candidate);
    if (picked.length >= 8) break;
  }
  return picked.map((candidate) => {
    const current = points[candidate.index];
    const previous = points[candidate.index - 1];
    const { year, month } = yearMonthOfRound(candidate.round);
    const rank = current.ranking.indexOf(candidate.playerId) + 1;
    return {
      id: `swing-${candidate.round}-${candidate.playerId}`,
      kind: 'swing',
      tags: ['swing'],
      round: candidate.round,
      year,
      month,
      pointIndex: candidate.index,
      title: `${nameOf(candidate.playerId)} の総資産 ${formatDelta(candidate.delta)}`,
      detail: [
        `前回の記録（${roundLabel(previous.round)}）から ${formatDelta(candidate.delta)}`,
        `総資産 ${formatOku(candidate.total)}（${rank}位）`,
      ],
      playerIds: [candidate.playerId],
      mine: seats.has(candidate.playerId),
      magnitude: Math.abs(candidate.delta),
      priority: PRIORITY.swing,
    };
  });
}

function coverageOf(
  points: readonly ChroniclePoint[],
  entries: readonly GameLogEntry[],
  truncated: boolean,
  override?: ChronicleCoverageInput,
): ChronicleCoverage {
  if (entries.length === 0) {
    return {
      fromRound: override?.fromRound ?? 0,
      fromLabel: roundLabel(override?.fromRound ?? 0),
      missingBefore: override?.missingBefore ?? true,
      truncated,
      note: 'この端末には出来事の記録がありません。資産と順位の変化だけを表示します。',
    };
  }
  if (override) {
    const fromRound = Math.max(0, Math.floor(override.fromRound));
    let note: string | null = null;
    if (override.missingBefore) {
      note = `出来事の記録は${roundLabel(fromRound)}からです（セーブの再開・再接続より前は記録していません）。それ以前も資産と順位の変化は表示します。`;
    }
    if (override.truncated) {
      const thinned = '記録が多いため、古い行から重要度の低い種類を間引いています。';
      note = note ? `${note}${thinned}` : thinned;
    }
    return {
      fromRound,
      fromLabel: roundLabel(fromRound),
      missingBefore: override.missingBefore,
      truncated: override.truncated,
      note,
    };
  }
  const first = entries[0];
  const fromRound = roundOfMonth(first.year, first.month);
  const missingBefore = fromRound > 0;
  let note: string | null = null;
  if (missingBefore && truncated) {
    note = `出来事の記録は${roundLabel(fromRound)}からです（400 行を超えたため、それ以前の行は端末に残っていません）。それ以前も資産と順位の変化は表示します。`;
  } else if (missingBefore) {
    note = `出来事の記録は${roundLabel(fromRound)}からです（セーブの再開・再接続より前は記録していません）。それ以前も資産と順位の変化は表示します。`;
  } else if (points.length > 0 && truncated) {
    note = '古い行は 400 行の上限で端末から消えています。';
  }
  return {
    fromRound,
    fromLabel: roundLabel(fromRound),
    missingBefore,
    truncated,
    note,
  };
}

/** 年表の絞り込み。`mine` はローカルの席が関わった行だけ。 */
export function filterChronicleItems(
  items: readonly ChronicleItem[],
  audience: 'all' | 'mine',
  kind: ChronicleKind | 'all',
): ChronicleItem[] {
  return items.filter((item) => (audience === 'all' || item.mine) && (kind === 'all' || item.tags.includes(kind)));
}

/**
 * チャートに載せる印を選ぶ。狭い画面では 1 か月 1 件、広い画面では 2 件まで。
 * 優先度（独占・順位・買収…）の高い順に採り、最後に月順へ戻す。
 */
export function selectChartMarkers(
  items: readonly ChronicleItem[],
  plotWidth: number,
  maxCount = 40,
): ChronicleItem[] {
  const width = Math.max(120, plotWidth);
  const perPoint = width < 520 ? 1 : 2;
  const limit = Math.max(8, Math.min(maxCount, Math.floor(width / 7)));
  const sorted = [...items].sort(
    (a, b) => b.priority - a.priority || b.magnitude - a.magnitude || a.round - b.round,
  );
  const used = new Map<number, number>();
  const chosen: ChronicleItem[] = [];
  for (const item of sorted) {
    const count = used.get(item.pointIndex) ?? 0;
    if (count >= perPoint) continue;
    used.set(item.pointIndex, count + 1);
    chosen.push(item);
    if (chosen.length >= limit) break;
  }
  chosen.sort((a, b) => a.round - b.round || b.priority - a.priority);
  return chosen;
}
