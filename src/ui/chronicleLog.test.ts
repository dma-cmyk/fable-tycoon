import { describe, expect, it } from 'vitest';
import { actorOf, createGame, cpuDecide, sanitizeState, step, type PublicState } from '../core/engine';
import type { Action, Fx } from '../core/types';
import { fixtureData } from '../core/test-fixture';
import { GameLog, type GameLogEntry, type GameLogKind } from './gameLog';
import { buildChronicle } from './assetChronicle';
import { CHRONICLE_LOG_LIMIT, ChronicleLog } from './chronicleLog';

const data = fixtureData;
const characters = ['momotaro', 'sinbad', 'alice', 'red_hood'];

function row(
  id: number,
  kind: GameLogKind,
  month: number,
  year = 1,
  text = `${kind} ${year}/${month}`,
): GameLogEntry {
  return {
    id,
    year,
    month,
    kind,
    actorId: 0,
    actorLabel: 'P0',
    category: kind === 'buyout' || kind === 'buy' ? 'property' : 'event',
    cats: ['event'],
    icon: '📰',
    text,
    detail: [],
    amounts: [],
    mine: true,
  };
}

interface Collected {
  state: PublicState;
  log: GameLog;
  collector: ChronicleLog;
  steps: Array<{ fx: readonly Fx[]; state: PublicState }>;
}

function playWithCollector(years: number, seed: number, maxEntries = 400): Collected {
  let state = createGame(data, {
    years,
    seed,
    players: characters.map((characterId, index) => ({
      name: `P${index}`,
      characterId,
      isCpu: true,
      cpuLevel: 2 as const,
    })),
  }).state;
  const log = new GameLog({ data, localSeats: () => [0], maxEntries });
  const collector = new ChronicleLog();
  const steps: Collected['steps'] = [];
  let guard = 0;
  while (state.phase.t !== 'game_over') {
    const actor = actorOf(state);
    if (actor === null) throw new Error('actor missing');
    const action: Action = cpuDecide(data, state);
    const result = step(data, state, actor, action);
    const publicState = sanitizeState(result.state) as PublicState;
    log.ingest(result.fx, publicState);
    collector.observe(log.entries);
    steps.push({ fx: result.fx, state: publicState });
    state = result.state;
    guard += 1;
    if (guard > 80_000) throw new Error('game did not finish');
  }
  return { state: sanitizeState(state) as PublicState, log, collector, steps };
}

describe('年表の記録（ChronicleLog）', () => {
  it('ログが400行で切れても、5年戦の年表は1年目から残る', () => {
    const { state, log, collector } = playWithCollector(5, 17);
    expect(log.truncated).toBe(true);
    expect(log.entries).toHaveLength(400);
    const firstLogRound = log.entries[0].year * 12 + log.entries[0].month;
    void firstLogRound;
    // 400行のログは前半を落としている。
    expect(log.entries[0].year).toBeGreaterThan(1);

    const snapshot = collector.snapshot();
    expect(snapshot.coverage.missingBefore).toBe(false);
    expect(snapshot.entries.some((entry) => entry.year === 1)).toBe(true);
    expect(snapshot.entries.length).toBeLessThan(CHRONICLE_LOG_LIMIT);
    expect(snapshot.coverage.truncated).toBe(false);

    const chronicle = buildChronicle(state, snapshot.entries, [0], {
      coverage: snapshot.coverage,
      nameOf: (id) => `P${id}`,
    });
    const logItems = chronicle.items.filter((item) => item.id.startsWith('log-'));
    expect(logItems.some((item) => item.year === 1)).toBe(true);
    expect(chronicle.coverage.missingBefore).toBe(false);
    expect(chronicle.coverage.note).toBeNull();

    // 5年戦の件数と保存量の目安（報告書 174g）。
    const bytes = JSON.stringify(snapshot.entries).length;
    console.log(`5y chronicle: ${snapshot.entries.length} rows, ~${Math.round(bytes / 1024)} KiB (JSON)`);
    expect(bytes).toBeLessThan(600_000);
  });

  it('上限を超えたら、優先度の低い種類の古い半分から落とし、区切り行は残す', () => {
    const collector = new ChronicleLog(12);
    collector.observe([
      row(1, 'goal', 4),
      row(2, 'goal', 5),
      row(3, 'goal', 6),
      row(4, 'skill', 4),
      row(5, 'skill', 5),
      row(6, 'event', 4),
      row(7, 'event', 5),
      row(8, 'buyout', 4),
      row(9, 'buyout', 5),
      row(10, 'buy', 4, 1, 'P0が 独占達成'),
      row(11, 'resume', 4),
    ]);
    let snapshot = collector.snapshot();
    expect(snapshot.entries.length).toBe(11);
    expect(snapshot.coverage.truncated).toBe(false);
    expect(snapshot.entries.filter((entry) => entry.kind === 'goal').map((entry) => entry.month)).toEqual([4, 5, 6]);

    // さらに増やすと、同じ「目的地」の古い方から落ちる。
    collector.observe([
      row(12, 'goal', 7),
      row(13, 'goal', 8),
      row(14, 'piper', 6, 1, '取り立て屋が変身'),
      row(15, 'event', 6, 1, 'イベントが起きた'),
    ]);
    snapshot = collector.snapshot();
    expect(snapshot.entries.length).toBe(12);
    expect(snapshot.coverage.dropped).toBe(3);
    expect(snapshot.entries.filter((entry) => entry.kind === 'goal').map((entry) => entry.month)).toEqual([7, 8]);
    expect(snapshot.entries.some((entry) => entry.kind === 'resume')).toBe(true);
    // 独占・買収・イベント・固有技は優先度が高いので残る。
    expect(snapshot.entries.some((entry) => entry.kind === 'buy')).toBe(true);
    expect(snapshot.entries.some((entry) => entry.kind === 'buyout')).toBe(true);
    expect(snapshot.entries.some((entry) => entry.kind === 'skill')).toBe(true);
  });

  it('再開・途中参加は、その月から「記録はここから」になる', () => {
    const { state } = playWithCollector(1, 7);
    const collector = new ChronicleLog();
    collector.observe([row(1, 'resume', 10), row(2, 'event', 10, 1, '再開後のイベント')]);
    const snapshot = collector.snapshot();
    expect(snapshot.coverage.missingBefore).toBe(true);
    expect(snapshot.coverage.fromRound).toBe(6); // 1年目10月 = 6
    const chronicle = buildChronicle(state, snapshot.entries, [0], {
      coverage: snapshot.coverage,
      nameOf: (id) => `P${id}`,
    });
    expect(chronicle.coverage.missingBefore).toBe(true);
    expect(chronicle.coverage.note).toContain('セーブ');
    expect(chronicle.coverage.fromRound).toBe(6);
  });

  it('移動・会話などの細かい行は年表の記録には入れない', () => {
    const collector = new ChronicleLog();
    collector.observe([
      { ...row(1, 'event', 4), kind: 'move', text: '📍 P0 → 東京' },
      { ...row(2, 'event', 4), kind: undefined, category: 'talk', text: '🗣️ P0: 行くぞ' },
      row(3, 'event', 4),
    ]);
    const entries = collector.snapshot().entries;
    expect(entries.map((entry) => entry.id)).toEqual([3]);
  });
});