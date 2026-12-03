import { describe, expect, it } from 'vitest';
import { actorOf, createGame, cpuDecide, sanitizeState, step, type PublicState } from '../core/engine';
import type { Action, Fx } from '../core/types';
import { fixtureData } from '../core/test-fixture';
import { GameLog } from './gameLog';
import {
  buildChronicle,
  filterChronicleItems,
  historyRoundLabels,
  pointIndexForRound,
  roundOfMonth,
  selectChartMarkers,
  yearMonthOfRound,
  type ChronicleItem,
  type ChronicleKind,
} from './assetChronicle';

const data = fixtureData;
const characters = ['momotaro', 'sinbad', 'alice', 'red_hood'];

interface StepRecord {
  fx: readonly Fx[];
  state: PublicState;
}

interface PlayedGame {
  state: PublicState;
  log: GameLog;
  steps: StepRecord[];
}

function play(years: number, seed: number, count = 4, maxEntries?: number): PlayedGame {
  let state = createGame(data, {
    years,
    seed,
    players: Array.from({ length: count }, (_, index) => ({
      name: `P${index}`,
      characterId: characters[index],
      isCpu: true,
      cpuLevel: 2 as const,
    })),
  }).state;
  const log = new GameLog({ data, localSeats: () => [0], maxEntries });
  const steps: StepRecord[] = [];
  let guard = 0;
  while (state.phase.t !== 'game_over') {
    const actor = actorOf(state);
    if (actor === null) throw new Error('actor missing');
    const action: Action = cpuDecide(data, state);
    const result = step(data, state, actor, action);
    const publicState = sanitizeState(result.state) as PublicState;
    log.ingest(result.fx, publicState);
    steps.push({ fx: result.fx, state: publicState });
    state = result.state;
    guard += 1;
    if (guard > 60_000) throw new Error('game did not finish');
  }
  return { state: sanitizeState(state) as PublicState, log, steps };
}

function item(
  id: string,
  pointIndex: number,
  kind: ChronicleKind,
  magnitude: number,
): ChronicleItem {
  const { year, month } = yearMonthOfRound(pointIndex);
  return {
    id,
    kind,
    tags: [kind],
    round: pointIndex,
    year,
    month,
    pointIndex,
    title: id,
    detail: [],
    playerIds: [],
    mine: false,
    magnitude,
    priority: kind === 'monopoly' ? 100 : 85,
  };
}

describe('資産推移の年表: 月とラウンドの対応', () => {
  it('4月始まりの12か月を0始まりのラウンドへ往復できる', () => {
    expect([4, 5, 6, 7, 8, 9, 10, 11, 12, 1, 2, 3].map((month) => roundOfMonth(1, month))).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11,
    ]);
    expect(roundOfMonth(2, 4)).toBe(12);
    for (let round = 0; round < 36; round += 1) {
      const { year, month } = yearMonthOfRound(round);
      expect(roundOfMonth(year, month)).toBe(round);
    }
  });

  it('実際の1年対局で、ログの年月が資産履歴の同じ月の点に載る', () => {
    const { state, log } = play(1, 7);
    const chronicle = buildChronicle(state, log.entries, [0], { nameOf: (id) => `P${id}` });
    expect(chronicle.points).toHaveLength(12);
    expect(chronicle.points.map((point) => point.round)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11,
    ]);
    expect(chronicle.coverage.missingBefore).toBe(false);
    const logItems = chronicle.items.filter((entry) => entry.id.startsWith('log-'));
    expect(logItems.length).toBeGreaterThan(10);
    for (const entry of logItems) {
      const id = Number(entry.id.slice('log-'.length));
      const row = log.entries.find((candidate) => candidate.id === id);
      expect(row, `log row ${id}`).toBeDefined();
      expect(entry.round).toBe(roundOfMonth(row!.year, row!.month));
      expect(entry.pointIndex).toBe(entry.round);
      expect(entry.year).toBe(row!.year);
      expect(entry.month).toBe(row!.month);
    }
    expect(logItems.some((entry) => entry.kind === 'event')).toBe(true);
    expect(chronicle.items.some((entry) => entry.kind === 'swing')).toBe(true);
    expect(chronicle.items.some((entry) => entry.kind === 'rank')).toBe(true);
    // 年表は古い順。
    for (let index = 1; index < chronicle.items.length; index += 1) {
      expect(chronicle.items[index].round).toBeGreaterThanOrEqual(chronicle.items[index - 1].round);
    }
  });

  it('大きな出来事を選ぶと月ごとに1件（狭い画面）・優先度の高い種類が残る', () => {
    const { state, log } = play(1, 7);
    const chronicle = buildChronicle(state, log.entries, [0], { nameOf: (id) => `P${id}` });
    const narrow = selectChartMarkers(chronicle.items, 300);
    expect(narrow.length).toBeGreaterThan(0);
    expect(narrow.length).toBeLessThanOrEqual(12);
    expect(new Set(narrow.map((entry) => entry.pointIndex)).size).toBe(narrow.length);
    for (let index = 1; index < narrow.length; index += 1) {
      expect(narrow[index].round).toBeGreaterThan(narrow[index - 1].round);
    }
    const wide = selectChartMarkers(chronicle.items, 1200);
    expect(wide.length).toBeGreaterThanOrEqual(narrow.length);
    expect(wide.length).toBeLessThanOrEqual(40);
  });
});

describe('資産推移の年表: ログが欠けたとき', () => {
  it('400行の上限で落ちた期間は記録なしと分かり、履歴の変化だけは残る', () => {
    const { state, log } = play(3, 11, 4, 400);
    expect(log.entries).toHaveLength(400);
    expect(log.truncated).toBe(true);
    const chronicle = buildChronicle(state, log.entries, [0], {
      logTruncated: log.truncated,
      nameOf: (id) => `P${id}`,
    });
    expect(chronicle.coverage.missingBefore).toBe(true);
    expect(chronicle.coverage.fromRound).toBeGreaterThan(0);
    expect(chronicle.coverage.note).toContain('400');
    const early = chronicle.items.filter((entry) => entry.round < chronicle.coverage.fromRound);
    expect(early.length).toBeGreaterThan(0);
    expect(early.every((entry) => entry.kind === 'swing' || entry.kind === 'rank')).toBe(true);
    expect(chronicle.items.some((entry) => entry.round >= chronicle.coverage.fromRound && entry.id.startsWith('log-'))).toBe(true);
    for (const entry of chronicle.items) {
      expect(entry.pointIndex).toBeGreaterThanOrEqual(0);
      expect(entry.pointIndex).toBeLessThan(chronicle.points.length);
    }
  });

  it('セーブ再開より前の月は、印を作らずに「記録なし」と説明する', () => {
    const { state, steps } = play(1, 7);
    const cut = steps.findIndex((entry) => entry.state.round >= 6);
    expect(cut).toBeGreaterThan(0);
    const resumed = new GameLog({ data, localSeats: () => [0] });
    resumed.markResume(steps[cut].state);
    for (let index = cut + 1; index < steps.length; index += 1) {
      resumed.ingest(steps[index].fx, steps[index].state);
    }
    expect(resumed.entries[0].kind).toBe('resume');
    const chronicle = buildChronicle(state, resumed.entries, [0], { nameOf: (id) => `P${id}` });
    expect(chronicle.coverage.missingBefore).toBe(true);
    expect(chronicle.coverage.fromRound).toBeGreaterThanOrEqual(5);
    expect(chronicle.coverage.note).toContain('セーブ');
    const early = chronicle.items.filter((entry) => entry.round < chronicle.coverage.fromRound);
    expect(early.every((entry) => entry.kind === 'swing' || entry.kind === 'rank')).toBe(true);
    expect(early.some((entry) => entry.kind === 'swing')).toBe(true);
    expect(chronicle.items.filter((entry) => entry.id.startsWith('log-')).every((entry) => entry.round >= chronicle.coverage.fromRound)).toBe(true);
    // 再開後に受け取った記録は残る。
    expect(chronicle.items.some((entry) => entry.id.startsWith('log-'))).toBe(true);
  });
});

describe('資産推移の年表: 間引き・絞り込み・優先度', () => {
  it('240点を超える対局でも、間引かれた履歴の各点に元の月が戻る', () => {
    const { state } = play(30, 3, 2);
    expect(state.round).toBeGreaterThan(240);
    expect(state.assetHistory.length).toBeLessThan(state.round);
    const labels = historyRoundLabels(state.round, state.assetHistory.length);
    expect(labels).toHaveLength(state.assetHistory.length);
    expect(labels[0]).toBe(0);
    expect(labels[labels.length - 1]).toBe(state.round - 1);
    expect(labels[1]).toBe(2); // 最初の間引きは2点おき
    for (let index = 0; index < labels.length; index += 1) {
      expect(pointIndexForRound(labels, labels[index])).toBe(index);
      if (index > 0) expect(labels[index]).toBeGreaterThan(labels[index - 1]);
    }
    // 間引かれた月は、その月を含む次の残った点に載る（効果が出た後の点）。
    expect(labels.includes(1)).toBe(false);
    expect(pointIndexForRound(labels, 1)).toBe(1);
    expect(labels[1]).toBe(2);
    const late = state.round - 2;
    if (!labels.includes(late)) {
      const index = pointIndexForRound(labels, late);
      expect(labels[index]).toBeGreaterThanOrEqual(late);
      expect(labels[index - 1]).toBeLessThan(late);
    }
    const chronicle = buildChronicle(state, [], [0], { nameOf: (id) => `P${id}` });
    expect(chronicle.points).toHaveLength(state.assetHistory.length);
    expect(chronicle.points[0].round).toBe(0);
    expect(chronicle.points[chronicle.points.length - 1].round).toBe(state.round - 1);
  }, 20_000);

  it('狭い画面では同じ月に1件、広い画面では2件まで。優先度の高い独占が選ばれる', () => {
    const entries = [
      item('event-a', 3, 'event', 10),
      item('monopoly-a', 3, 'monopoly', 5),
      item('event-b', 4, 'event', 20),
    ];
    const narrow = selectChartMarkers(entries, 300);
    expect(narrow.map((entry) => entry.id)).toEqual(['monopoly-a', 'event-b']);
    const wide = selectChartMarkers(entries, 900);
    expect(wide.filter((entry) => entry.pointIndex === 3).map((entry) => entry.id)).toEqual([
      'monopoly-a',
      'event-a',
    ]);
    expect(wide.length).toBeLessThanOrEqual(40);
  });

  it('「自分」と種類の絞り込みは、印と年表の同じ配列に効く', () => {
    const { state, log } = play(1, 7);
    const chronicle = buildChronicle(state, log.entries, [0], { nameOf: (id) => `P${id}` });
    const mine = filterChronicleItems(chronicle.items, 'mine', 'all');
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((entry) => entry.mine)).toBe(true);
    const events = filterChronicleItems(chronicle.items, 'all', 'event');
    expect(events.length).toBeGreaterThan(0);
    expect(events.every((entry) => entry.tags.includes('event'))).toBe(true);
    const monopolies = filterChronicleItems(chronicle.items, 'all', 'monopoly');
    expect(monopolies.every((entry) => entry.tags.includes('monopoly'))).toBe(true);
    expect(selectChartMarkers(events, 300).every((entry) => entry.tags.includes('event'))).toBe(true);
  });
});