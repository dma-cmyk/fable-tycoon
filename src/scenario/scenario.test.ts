import { beforeAll, describe, expect, it } from 'vitest';
import { GAME_DATA } from '../data/index';
import { actorOf, cpuDecide, createGame, netWorth, step } from '../core/engine';
import type { GameState, Industry } from '../core/types';
import type { Medal } from '../editorial/types';
import { SCENARIOS, scenarioById, scenarioDefinitionIssues, type ScenarioDefinition } from './definitions';
import { createScenarioGame } from './engine';
import { evaluateScenario, planScenarioResult, scenarioEvidenceLines } from './result';

const finals = new Map<string, GameState>();

function play(def: ScenarioDefinition): GameState {
  const created = createScenarioGame(GAME_DATA, def);
  let state = created.state;
  let guard = 0;
  while (state.phase.t !== 'game_over' && guard < 5000) {
    const actor = actorOf(state);
    if (actor === null) break;
    // 1人目（人間席）の入力だけを Lv2 相当の CPU に代理させる。計画書 §8-A と同じ計測方法。
    const view = actor === 0 ? { ...state, players: state.players.map((p, i) => (i === 0 ? { ...p, cpuLevel: 2 as const } : p)) } : state;
    state = step(GAME_DATA, state, actor, cpuDecide(GAME_DATA, view)).state;
    guard += 1;
  }
  return state;
}

beforeAll(() => {
  for (const def of SCENARIOS) finals.set(def.id, play(def));
});

function finalOf(id: string): GameState {
  const state = finals.get(id);
  if (!state) throw new Error(`scenario ${id} was not played`);
  return state;
}

function defOf(id: string): ScenarioDefinition {
  const def = scenarioById(id);
  if (!def) throw new Error(`scenario ${id} is not defined`);
  return def;
}

function medalOf(def: ScenarioDefinition, state: GameState): Medal {
  return evaluateScenario(def, state, 0).medal;
}

function ownedIds(state: GameState, playerId = 0): string[] {
  const out: string[] = [];
  for (const city of GAME_DATA.cities) {
    for (const property of city.properties) {
      if (state.owner[property.id] === playerId) out.push(property.id);
    }
  }
  return out;
}

function industryCityIds(state: GameState, industry: Industry, playerId = 0): string[] {
  const out = new Set<string>();
  for (const city of GAME_DATA.cities) {
    for (const property of city.properties) {
      if (state.owner[property.id] === playerId && property.industry === industry) out.add(city.id);
    }
  }
  return [...out];
}

function keepOwned(state: GameState, count: number): void {
  for (const id of ownedIds(state).slice(count)) delete state.owner[id];
}

function stripIndustry(state: GameState, industry: Industry, keep: readonly string[]): void {
  const keepSet = new Set(keep);
  for (const city of GAME_DATA.cities) {
    if (keepSet.has(city.id)) continue;
    for (const property of city.properties) {
      if (property.industry === industry && state.owner[property.id] === 0) delete state.owner[property.id];
    }
  }
}

function setNetWorth(state: GameState, value: number): void {
  state.players[0].cash += value - netWorth(GAME_DATA, state, 0);
}

describe('scenario definitions', () => {
  it('are statically valid against the current board and cards', () => {
    for (const def of SCENARIOS) {
      expect(scenarioDefinitionIssues(def, GAME_DATA)).toEqual([]);
      // 記事プールの追加（177f・177k）で固定手順の乱数が変わった号は seed を取り直し、版を上げた。
      const revisions = { 'port-ledger': 3, 'debt-escape': 2, 'ai-boom': 4 } as const;
      expect(def.revision).toBe(revisions[def.id]);
      expect(def.roster[0].isCpu).toBe(false);
      expect(def.roster.slice(1).every((entry) => entry.cpuLevel === 2)).toBe(true);
    }
  });

  it('start with the defined city, seats, cash base and cards, with no owned property', () => {
    for (const def of SCENARIOS) {
      const created = createScenarioGame(GAME_DATA, def);
      const state = created.state;
      expect(state.config.years).toBe(def.years);
      expect('seed' in state.config).toBe(false);
      expect(state.players.map((player) => player.nodeId)).toEqual(
        def.roster.map(() => `c:${def.startCityId}`),
      );
      expect(state.players.map((player) => player.characterId)).toEqual(def.roster.map((entry) => entry.characterId));
      expect(state.players.map((player) => player.isCpu)).toEqual([false, true, true]);
      expect(state.players.map((player) => player.cpuLevel)).toEqual([1, 2, 2]);
      expect(state.players.map((player) => player.cards)).toEqual(def.startingCards);
      expect(Object.keys(state.owner)).toHaveLength(0);
      expect(JSON.stringify(state)).not.toContain(def.id);
      // 月替わり記事の初回効果は全席に同じだけ掛かる。設定した初期現金の差はそのまま残る。
      const delta = state.players[1].cash - def.startingCash[1];
      expect(state.players[0].cash).toBe(def.startingCash[0] + delta);
    }
  });

  it('does not change what a normal createGame produces for the same seed', () => {
    const config = {
      years: 3,
      seed: 424242,
      players: [
        { name: 'A', characterId: 'momotaro', isCpu: false },
        { name: 'B', characterId: 'red_hood', isCpu: true, cpuLevel: 2 as const },
      ],
    };
    const created = createGame(GAME_DATA, config);
    expect(created.state.players.map((player) => player.nodeId)).toEqual([
      created.state.players[0].nodeId,
      created.state.players[0].nodeId,
    ]);
    expect(JSON.stringify(created.state)).not.toContain('port-ledger');
    expect(JSON.stringify(created.fx)).not.toContain('scenario');
  });
});

describe('scenario grading', () => {
  it('reaches platinum on the fixed play sequence for all three issues', () => {
    for (const def of SCENARIOS) {
      expect(medalOf(def, finalOf(def.id))).toBe('platinum');
    }
  });

  it('has no medal before the final year settlement is acknowledged', () => {
    for (const def of SCENARIOS) {
      const pending = structuredClone(finalOf(def.id));
      pending.phase = { t: 'turn_start' };
      expect(medalOf(def, pending)).toBe('none');
    }
  });

  it('port ledger: bronze / silver / gold / platinum boundaries use distinct shipping cities and cash', () => {
    const def = defOf('port-ledger');
    const base = finalOf(def.id);
    expect(industryCityIds(base, 'shipping')).toHaveLength(3);
    const evidence = scenarioEvidenceLines(def, evaluateScenario(def, base, 0));
    expect(evidence.find((line) => line.label === '物流・海運の都市')?.value).toBe('3件');

    const silver = structuredClone(base);
    stripIndustry(silver, 'shipping', industryCityIds(base, 'shipping').slice(0, 2));
    expect(medalOf(def, silver)).toBe('silver');

    const bronze = structuredClone(base);
    stripIndustry(bronze, 'shipping', industryCityIds(base, 'shipping').slice(0, 1));
    expect(medalOf(def, bronze)).toBe('bronze');

    const none = structuredClone(base);
    stripIndustry(none, 'shipping', []);
    expect(medalOf(def, none)).toBe('none');

    const gold = structuredClone(base);
    gold.players[0].cash = 299.9;
    expect(medalOf(def, gold)).toBe('gold');

    const platinum = structuredClone(base);
    platinum.players[0].cash = 300;
    expect(medalOf(def, platinum)).toBe('platinum');

    const negative = structuredClone(base);
    negative.players[0].cash = -0.1;
    expect(medalOf(def, negative)).toBe('none');
  });

  it('debt escape: recovery, property, net worth, rank and cash boundaries', () => {
    const def = defOf('debt-escape');
    const base = finalOf(def.id);
    expect(medalOf(def, base)).toBe('platinum');

    const second = structuredClone(base);
    const ranking = structuredClone(second.phase);
    if (ranking.t !== 'game_over') throw new Error('final state');
    ranking.ranking = [ranking.ranking[1], ranking.ranking[0], ranking.ranking[2]];
    second.phase = ranking;
    expect(medalOf(def, second)).toBe('gold');

    const cashLow = structuredClone(base);
    cashLow.players[0].cash = 79.9;
    expect(medalOf(def, cashLow)).toBe('gold');

    const cashBoundary = structuredClone(base);
    cashBoundary.players[0].cash = 80;
    expect(medalOf(def, cashBoundary)).toBe('platinum');

    const oneProperty = structuredClone(base);
    keepOwned(oneProperty, 1);
    oneProperty.players[0].cash = 10;
    expect(netWorth(GAME_DATA, oneProperty, 0)).toBeLessThan(100);
    expect(medalOf(def, oneProperty)).toBe('silver');

    const noProperty = structuredClone(base);
    keepOwned(noProperty, 0);
    noProperty.players[0].cash = 10;
    expect(medalOf(def, noProperty)).toBe('bronze');

    const negative = structuredClone(base);
    negative.players[0].cash = -1;
    expect(medalOf(def, negative)).toBe('none');
  });

  it('AI boom: 1 / 2 / 3 / 4 tech cities and the 2,500 / 3,500 net worth boundaries', () => {
    const def = defOf('ai-boom');
    const base = finalOf(def.id);
    expect(medalOf(def, base)).toBe('platinum');
    expect(industryCityIds(base, 'tech')).toHaveLength(4);

    const three = structuredClone(base);
    stripIndustry(three, 'tech', industryCityIds(base, 'tech').slice(0, 3));
    expect(medalOf(def, three)).toBe('gold');

    const two = structuredClone(base);
    stripIndustry(two, 'tech', industryCityIds(base, 'tech').slice(0, 2));
    expect(medalOf(def, two)).toBe('silver');

    const one = structuredClone(base);
    stripIndustry(one, 'tech', industryCityIds(base, 'tech').slice(0, 1));
    expect(medalOf(def, one)).toBe('bronze');

    const none = structuredClone(base);
    stripIndustry(none, 'tech', []);
    expect(medalOf(def, none)).toBe('none');

    const belowGold = structuredClone(three);
    setNetWorth(belowGold, 2499.9);
    expect(medalOf(def, belowGold)).toBe('silver');

    const atGold = structuredClone(three);
    setNetWorth(atGold, 2500);
    expect(medalOf(def, atGold)).toBe('gold');

    const belowPlatinum = structuredClone(base);
    setNetWorth(belowPlatinum, 3499.9);
    expect(medalOf(def, belowPlatinum)).toBe('gold');

    const atPlatinum = structuredClone(base);
    setNetWorth(atPlatinum, 3500);
    expect(medalOf(def, atPlatinum)).toBe('platinum');
  });
});

describe('scenario best only', () => {
  const record = {
    scenarioId: 'port-ledger',
    revision: 1,
    medal: 'gold' as const,
    earnedAt: 100,
    evidence: { cash: 300 },
  };

  it('keeps the previous best when a retry is lower or equal', () => {
    expect(planScenarioResult(record, { ...record, medal: 'silver', earnedAt: 200 })).toEqual({
      action: 'keep',
      record,
    });
    expect(planScenarioResult(record, { ...record, earnedAt: 200 })).toEqual({ action: 'keep', record });
  });

  it('writes a first result and a strictly higher retry', () => {
    expect(planScenarioResult(undefined, record)).toEqual({ action: 'write', record });
    const platinum = { ...record, medal: 'platinum' as const, earnedAt: 200 };
    expect(planScenarioResult(record, platinum)).toEqual({ action: 'write', record: platinum });
  });
});
describe('grade copy matches the evaluated thresholds', () => {
  const format = new Intl.NumberFormat('ja-JP');
  const cases: { id: string; values: number[] }[] = [
    { id: 'port-ledger', values: [0, 1, 2, 3, 300] },
    { id: 'debt-escape', values: [0, 1, 100, 80] },
    { id: 'ai-boom', values: [1, 2, 3, 2500, 4, 3500] },
  ];

  it('embeds every limit used by the evaluator in the displayed condition', () => {
    for (const entry of cases) {
      const def = defOf(entry.id);
      const text = def.grades.map((grade) => grade.condition).join('\n');
      for (const value of entry.values) {
        expect(text).toContain(format.format(value));
      }
    }
  });

  it('keeps the cash and net-worth boundaries the tests use in the copy', () => {
    expect(defOf('port-ledger').grades.find((grade) => grade.medal === 'platinum')?.condition).toContain('300億');
    expect(defOf('ai-boom').grades.find((grade) => grade.medal === 'gold')?.condition).toContain('2,500億');
    expect(defOf('ai-boom').grades.find((grade) => grade.medal === 'platinum')?.condition).toContain('3,500億');
    expect(defOf('debt-escape').grades.find((grade) => grade.medal === 'gold')?.condition).toContain('100億');
    expect(defOf('debt-escape').grades.find((grade) => grade.medal === 'platinum')?.condition).toContain('80億');
  });
});
