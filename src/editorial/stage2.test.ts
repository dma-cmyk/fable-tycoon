import { beforeAll, describe, expect, it } from 'vitest';
import { GAME_DATA } from '../data/index';
import { actorOf, cpuDecide, createGame, sanitizeState, step, type PublicState } from '../core/engine';
import type { Fx, PlayerSetup } from '../core/types';
import type { ServerMsg } from '../net/protocol';
import type { Session } from '../net/session-types';
import { createScenarioGame } from '../scenario/engine';
import { evaluateScenario } from '../scenario/result';
import { scenarioById } from '../scenario/definitions';
import { ObservationRun } from './observe';
import { EditorialService } from './recorder';
import type { EditorialStore } from './store';
import type { EditorialSnapshot, ScenarioResultRecord } from './types';

const PLAYERS: PlayerSetup[] = [
  { name: 'あなた', characterId: 'momotaro', isCpu: false, cpuLevel: 2 },
  { name: '赤ずきん', characterId: 'red_hood', isCpu: true, cpuLevel: 2 },
  { name: 'アリス', characterId: 'alice', isCpu: true, cpuLevel: 2 },
];

function freshState(): PublicState {
  return sanitizeState(createGame(GAME_DATA, { years: 3, seed: 1, players: PLAYERS }).state);
}

function journeyRun(track = true): ObservationRun {
  return new ObservationRun({
    gameId: 'game-1',
    mode: 'local',
    myPlayerIds: [0],
    subjectPlayerId: 0,
    trackJourney: track,
  });
}

function goals(...cityIds: string[]): Fx[] {
  return cityIds.map((cityId) => ({ t: 'goal', playerId: 0, cityId, bonus: 10 }) as Fx);
}

describe('one-run three-region badge', () => {
  it('is awarded once when the same run reaches three ground regions', () => {
    const state = freshState();
    const observer = journeyRun();
    const first = observer.observe({ state, fx: goals('amsterdam', 'tokyo'), source: 'update' });
    expect(first.journeyBadge).toBeUndefined();
    const third = observer.observe({ state, fx: goals('cairo'), source: 'update' });
    expect(third.journeyBadge).toBe('three-regions-one-run');
    const fourth = observer.observe({ state, fx: goals('sydney'), source: 'update' });
    expect(fourth.journeyBadge).toBeUndefined();
  });

  it('does not count repeated cities of the same region', () => {
    const state = freshState();
    const batch = journeyRun().observe({ state, fx: goals('tokyo', 'seoul', 'paris'), source: 'update' });
    expect(batch.journeyBadge).toBeUndefined();
  });

  it('does not count otherworldly worlds as ground regions', () => {
    const state = freshState();
    const batch = journeyRun().observe({
      state,
      fx: goals('heaven-gate', 'tokyo', 'paris'),
      source: 'update',
    });
    expect(batch.journeyBadge).toBeUndefined();
  });

  it('does not count a pass-through path as arrival', () => {
    const state = freshState();
    const batch = journeyRun().observe({
      state,
      fx: [
        { t: 'move', playerId: 0, path: ['c:tokyo', 'c:paris', 'c:cairo'] },
      ] as Fx[],
      source: 'update',
    });
    expect(batch.journeyBadge).toBeUndefined();
  });

  it('does not add up regions across a resume or a new run', () => {
    const state = freshState();
    const beforeResume = journeyRun();
    expect(beforeResume.observe({ state, fx: goals('tokyo', 'paris'), source: 'update' }).journeyBadge).toBeUndefined();
    // 再開後の新しい run は、前の区間の地域を持っていない。
    const afterResume = journeyRun();
    expect(afterResume.observe({ state, fx: goals('cairo'), source: 'update' }).journeyBadge).toBeUndefined();
    // 再開フラグ（登録対象外）では、3地域そろっても記念印にしない。
    const notEligible = journeyRun(false);
    expect(notEligible.observe({ state, fx: goals('tokyo', 'paris', 'cairo'), source: 'update' }).journeyBadge).toBeUndefined();
  });
});

describe('scenario record path', () => {
  let final: PublicState;
  const scenario = scenarioById('debt-escape')!;

  beforeAll(() => {
    let state = createScenarioGame(GAME_DATA, scenario).state;
    let steps = 0;
    while (state.phase.t !== 'game_over' && steps < 5000) {
      const actor = actorOf(state);
      if (actor === null) break;
      const view = actor === 0
        ? { ...state, players: state.players.map((player, index) => (index === 0 ? { ...player, cpuLevel: 2 as const } : player)) }
        : state;
      state = step(GAME_DATA, state, actor, cpuDecide(GAME_DATA, view)).state;
      steps += 1;
    }
    final = sanitizeState(state);
  });

  it('stores the special-issue grade without creating a normal edition', async () => {
    const calls = {
      register: 0,
      batches: [] as { gameId?: string; final?: unknown }[],
      scenarios: [] as ScenarioResultRecord[],
    };
    const fakeStore = {
      registerEdition: async () => {
        calls.register += 1;
      },
      commit: async (batch: { gameId?: string; final?: unknown }) => {
        calls.batches.push(batch);
        return { ok: true, newClippings: [], newCityFacts: [], final: null, journeyBadgeNew: null };
      },
      commitScenario: async (record: ScenarioResultRecord) => {
        calls.scenarios.push(record);
        return { saved: true, best: record };
      },
      idle: async () => undefined,
      loadAll: async (): Promise<EditorialSnapshot> => ({
        editions: [],
        clippings: [],
        cities: [],
        journeyBadges: [],
        scenarioResults: [...calls.scenarios],
      }),
    };
    const service = new EditorialService();
    Object.defineProperty(service, 'store', { configurable: true, value: fakeStore as unknown as EditorialStore });
    const hook = service.localHook();
    const start = sanitizeState(createScenarioGame(GAME_DATA, scenario).state);
    hook.session({
      gameId: 'scenario-debt',
      createdAt: 1,
      years: scenario.years,
      scenario: { id: scenario.id, revision: scenario.revision },
      players: PLAYERS,
      humanSeats: [0],
      seatToPlayer: () => 0,
      state: start,
      resumed: false,
    });
    hook.adopted({
      t: 'snapshot',
      seq: 1,
      state: final,
      deadline: null,
      lobby: {} as never,
      gen: 1,
    } as Extract<ServerMsg, { t: 'snapshot' | 'update' }>);

    expect(final.phase.t).toBe('game_over');
    expect(evaluateScenario(scenario, final, 0).medal).toBe('platinum');
    expect(service.errorText).toBeNull();
    expect((service as unknown as { local: { scenario: unknown } | null }).local?.scenario).toEqual({
      id: 'debt-escape',
      revision: 1,
    });
    const addendum = await service.resultAddendum(
      { mode: 'local' } as Session,
      final,
    );

    expect(calls.register).toBe(0);
    expect(calls.batches.some((batch) => batch.gameId !== undefined || batch.final !== undefined)).toBe(false);
    expect(calls.scenarios).toHaveLength(1);
    expect(calls.scenarios[0]).toMatchObject({ scenarioId: 'debt-escape', revision: 1, medal: 'platinum' });
    expect(addendum?.scenario?.medal).toBe('platinum');
    expect(addendum?.nextGoal).toBeNull();
  });
});
