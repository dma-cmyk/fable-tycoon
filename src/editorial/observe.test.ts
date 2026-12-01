import { describe, expect, it } from 'vitest';
import { GAME_DATA } from '../data/index';
import { actorOf, createGame, cpuDecide, sanitizeState, step, type PublicState } from '../core/engine';
import type { Fx, PlayerSetup } from '../core/types';
import { nodeForCity } from '../core/graph';
import { ObservationRun } from './observe';
import { canRegisterEdition } from './records';

const PLAYERS: PlayerSetup[] = [
  { name: 'あなた', characterId: 'momotaro', isCpu: false, cpuLevel: 2 },
  { name: '赤ずきん', characterId: 'red_hood', isCpu: true, cpuLevel: 2 },
  { name: 'アリス', characterId: 'alice', isCpu: true, cpuLevel: 2 },
];

function freshState(years = 3, seed = 1): PublicState {
  const result = createGame(GAME_DATA, { years, seed, players: PLAYERS });
  return sanitizeState(result.state);
}

function run(): ObservationRun {
  return new ObservationRun({ gameId: 'game-1', mode: 'local', myPlayerIds: [0], subjectPlayerId: 0 });
}

describe('ObservationRun articles', () => {
  it('records the same article once across a start snapshot and its opening update', () => {
    const state = freshState();
    state.activeEventId = 'ai-bubble-again';
    const observer = run();
    const first = observer.observe({ state, fx: [], source: 'snapshot' });
    expect(first.articles.map((article) => article.eventId)).toEqual(['ai-bubble-again']);

    const again = observer.observe({
      state,
      fx: [{ t: 'event_open', eventId: 'ai-bubble-again', playerId: 1 }],
      source: 'update',
    });
    expect(again.articles).toEqual([]);
  });

  it('records an event that opens and closes in the same update (choice-less / CPU)', () => {
    const state = freshState();
    const observer = run();
    const batch = observer.observe({
      state,
      fx: [
        { t: 'event_open', eventId: 'piper_deal', playerId: 1 },
        { t: 'event_close' },
      ] as Fx[],
      source: 'update',
    });
    expect(batch.articles.map((article) => article.eventId)).toEqual(['piper_deal']);
  });

  it('records a received special article from the active event on a snapshot', () => {
    const state = freshState();
    state.activeEventId = 'piper_confiscate';
    const batch = run().observe({ state, fx: [], source: 'snapshot' });
    expect(batch.articles).toEqual([{ eventId: 'piper_confiscate', year: state.year, month: state.month }]);
  });
});

describe('ObservationRun cities', () => {
  it('records a third destination as the ground goal and the heaven landing separately', () => {
    const state = freshState();
    const heaven = nodeForCity(GAME_DATA, 'heaven-gate')!;
    state.current = 0;
    state.phase = { t: 'buy', cityId: 'heaven-gate' };
    state.players[0].nodeId = heaven;
    const observer = run();
    const batch = observer.observe({
      state,
      fx: [
        { t: 'goal', playerId: 0, cityId: 'amsterdam', bonus: 100 },
        { t: 'warp', playerId: 0, nodeId: heaven, via: 'realm' },
      ],
      source: 'snapshot',
    });
    expect(batch.cityFacts.map((fact) => fact.cityId).sort()).toEqual(['amsterdam', 'heaven-gate']);
    expect(batch.cityFacts.every((fact) => fact.visit)).toBe(true);
    expect(batch.cityFacts.every((fact) => !fact.monopoly)).toBe(true);
  });

  it('does not count an event warp or a transited station as a visit', () => {
    const state = freshState();
    state.current = 0;
    state.phase = { t: 'turn_start' };
    state.players[0].nodeId = nodeForCity(GAME_DATA, 'hell-gate')!;
    const batch = run().observe({
      state,
      fx: [{ t: 'warp', playerId: 0, nodeId: nodeForCity(GAME_DATA, 'hell-gate')!, via: 'event' }],
      source: 'snapshot',
    });
    expect(batch.cityFacts).toEqual([]);
  });

  it('records a buyout as a crown without inventing a visit', () => {
    const state = freshState();
    const tokyo = GAME_DATA.cities.find((city) => city.id === 'tokyo')!;
    for (const property of tokyo.properties) state.owner[property.id] = 0;
    state.current = 0;
    state.phase = { t: 'turn_start' };
    const batch = run().observe({
      state,
      fx: [
        {
          t: 'buyout',
          playerId: 0,
          fromId: 1,
          propertyId: tokyo.properties[0].id,
          amount: 10,
          brokeMonopoly: true,
        },
      ],
      source: 'update',
    });
    expect(batch.cityFacts).toEqual([{ cityId: 'tokyo', year: state.year, month: state.month, visit: false, monopoly: true }]);
  });

  it('does not record another player’s arrival or ownership', () => {
    const state = freshState();
    const tokyo = GAME_DATA.cities.find((city) => city.id === 'tokyo')!;
    for (const property of tokyo.properties) state.owner[property.id] = 1;
    const batch = run().observe({
      state,
      fx: [
        { t: 'goal', playerId: 1, cityId: 'osaka', bonus: 10 },
        { t: 'buy', playerId: 1, propertyId: tokyo.properties[0].id, monopoly: true },
      ],
      source: 'update',
    });
    expect(batch.cityFacts).toEqual([]);
  });

  it('records ownership visible on a snapshot even when no purchase fx survived', () => {
    const state = freshState();
    const city = GAME_DATA.cities.find((entry) => entry.id === 'kyoto')!;
    for (const property of city.properties) state.owner[property.id] = 0;
    const batch = run().observe({ state, fx: [], source: 'snapshot' });
    expect(batch.cityFacts.some((fact) => fact.cityId === 'kyoto' && fact.monopoly)).toBe(true);
  });
});

describe('ObservationRun final', () => {
  it('projects rank, unrounded assets, arrivals, monopolies and tourism cities once', () => {
    const state = freshState();
    const kyoto = GAME_DATA.cities.find((city) => city.id === 'kyoto')!;
    for (const property of kyoto.properties) state.owner[property.id] = 0;
    const tourismCities = GAME_DATA.cities
      .filter((city) => city.id !== 'kyoto' && city.properties.some((property) => property.industry === 'tourism'))
      .slice(0, 2);
    for (const city of tourismCities) {
      for (const property of city.properties.filter((property) => property.industry === 'tourism')) {
        state.owner[property.id] = 0;
      }
    }
    state.phase = { t: 'game_over', ranking: [1, 2, 0] };
    state.players[0].goals = 1;
    state.players[0].cash = 123.456;
    const observer = run();
    const first = observer.observe({ state, fx: [], source: 'update' });
    expect(first.final).toBeDefined();
    expect(first.final?.rank).toBe(3);
    expect(first.final?.goals).toBe(1);
    expect(first.final?.cash).toBe(123.456);
    expect(first.final?.monopolyCount).toBeGreaterThanOrEqual(1);
    expect(first.final?.tourismCityCount).toBeGreaterThanOrEqual(2);
    expect(observer.hasFinal).toBe(true);

    const again = observer.observe({ state, fx: [], source: 'snapshot' });
    expect(again.final).toBeUndefined();
  });

  it('never creates a normal edition final for online or unregistered runs', () => {
    const state = freshState();
    state.phase = { t: 'game_over', ranking: [0, 1, 2] };
    const online = new ObservationRun({ gameId: 'room-1', mode: 'online', myPlayerIds: [0], subjectPlayerId: null });
    expect(online.observe({ state, fx: [], source: 'update' }).final).toBeUndefined();
    const unregistered = new ObservationRun({ gameId: null, mode: 'local', myPlayerIds: [0], subjectPlayerId: 0 });
    expect(unregistered.observe({ state, fx: [], source: 'update' }).final).toBeUndefined();
  });
});

describe('normal edition registration predicate', () => {
  it('accepts only a finite solo CPU game started on this page', () => {
    expect(
      canRegisterEdition({ mode: 'local', resumed: false, years: 1, players: PLAYERS, humanSeats: [0] }),
    ).toBe(true);
    expect(
      canRegisterEdition({ mode: 'local', resumed: true, years: 1, players: PLAYERS, humanSeats: [0] }),
    ).toBe(false);
    expect(
      canRegisterEdition({ mode: 'local', resumed: false, years: 0, players: PLAYERS, humanSeats: [0] }),
    ).toBe(false);
    const hotseat: PlayerSetup[] = PLAYERS.map((player) => ({ ...player, isCpu: false }));
    expect(
      canRegisterEdition({ mode: 'local', resumed: false, years: 1, players: hotseat, humanSeats: [0, 1, 2] }),
    ).toBe(false);
    expect(
      canRegisterEdition({ mode: 'online', resumed: false, years: 1, players: PLAYERS, humanSeats: [0] }),
    ).toBe(false);
  });
});

describe('observation isolation', () => {
  it('leaves state and fx identical to the same seeded actions without observation', () => {
    function play(withObserver: boolean): { states: string[]; fx: string[] } {
      const initial = createGame(GAME_DATA, { years: 1, seed: 4, players: PLAYERS });
      let state = initial.state;
      const observer = withObserver ? run() : null;
      observer?.observe({ state: sanitizeState(state), fx: initial.fx, source: 'snapshot' });
      const states: string[] = [];
      const fx: string[] = [];
      let steps = 0;
      while (state.phase.t !== 'game_over' && steps < 5000) {
        steps += 1;
        const actor = actorOf(state);
        if (actor === null) break;
        const result = step(GAME_DATA, state, actor, cpuDecide(GAME_DATA, state));
        state = result.state;
        states.push(JSON.stringify(sanitizeState(state)));
        fx.push(JSON.stringify(result.fx));
        observer?.observe({ state: sanitizeState(state), fx: result.fx, source: 'update' });
      }
      return { states, fx };
    }
    const plain = play(false);
    const observed = play(true);
    expect(observed.states).toEqual(plain.states);
    expect(observed.fx).toEqual(plain.fx);
    expect(plain.states.length).toBeGreaterThan(10);
  }, 20_000);
});