import { describe, expect, it } from 'vitest';
import { createGame, sanitizeState } from '../core/engine';
import { GAME_DATA } from '../data/index';
import type { LobbyView, ServerMsg } from './protocol';
import { buildReplaySnapshot, gameStartFx } from './online-session';

const lobby: LobbyView = {
  roomId: 'REPLAY01',
  status: 'playing',
  seats: [
    {
      index: 0,
      kind: 'human',
      name: 'A',
      characterId: 'momotaro',
      cpuLevel: 1,
      connected: true,
      isHost: true,
      autoplay: false,
    },
    {
      index: 1,
      kind: 'human',
      name: 'B',
      characterId: 'alice',
      cpuLevel: 1,
      connected: true,
      isHost: false,
      autoplay: false,
    },
  ],
  settings: { years: 1, turnSeconds: 0, visibility: 'private' },
};

/**
 * The host broadcasts the start snapshot and then the start update synchronously; GameScreen is
 * created one microtask later and subscribes after both. This is that message order.
 */
function startPair(): {
  snapshot: Extract<ServerMsg, { t: 'snapshot' }>;
  update: Extract<ServerMsg, { t: 'update' }>;
} {
  const created = createGame(GAME_DATA, {
    years: 1,
    seed: 2, // first April event is `season-new-fiscal`, auto-applied (no choice)
    players: [
      { name: 'A', characterId: 'momotaro', isCpu: false },
      { name: 'B', characterId: 'alice', isCpu: false },
    ],
  });
  const state = sanitizeState(created.state);
  return {
    snapshot: { t: 'snapshot', seq: 1, state, deadline: null, lobby, gen: 1 },
    update: { t: 'update', seq: 2, by: 0, fx: created.fx, state, deadline: null, gen: 1 },
  };
}

describe('late-subscriber replay', () => {
  it('carries the start update fx so a screen created after the synchronous broadcast presents it', () => {
    const { snapshot, update } = startPair();
    const startFx = gameStartFx(snapshot, update, 1);
    expect(startFx).toEqual(update.fx);
    const message = buildReplaySnapshot(snapshot, update, lobby, 1, update.seq, null, startFx);

    expect(message?.t).toBe('snapshot');
    expect(message?.seq).toBe(update.seq);
    expect(message?.replayFx).toEqual(update.fx);
    expect(
      message?.replayFx?.some(
        (fx) => fx.t === 'event_open' && fx.eventId === 'season-new-fiscal',
      ),
    ).toBe(true);
  });

  it('never invents a replayFx when the session did not pass the one-shot start fx', () => {
    const { snapshot, update } = startPair();
    const message = buildReplaySnapshot(snapshot, update, lobby, 1, update.seq, null);
    expect(message?.t).toBe('snapshot');
    expect('replayFx' in (message ?? {})).toBe(false);
  });

  it('does not treat a mid-game update as a start update', () => {
    const { snapshot, update } = startPair();
    const midSnapshot = { ...snapshot, seq: 21 };
    const midUpdate = { ...update, seq: 22 };
    expect(gameStartFx(midSnapshot, midUpdate, 1)).toBeNull();
    const message = buildReplaySnapshot(midSnapshot, midUpdate, lobby, 1, 22, null, null);
    expect('replayFx' in (message ?? {})).toBe(false);
  });

  it('does not treat a resync snapshot as the game-start snapshot', () => {
    const { snapshot, update } = startPair();
    const resync = { ...snapshot, resync: true };
    expect(gameStartFx(resync, update, 1)).toBeNull();
  });

  it('does not cross generations', () => {
    const { snapshot, update } = startPair();
    expect(gameStartFx({ ...snapshot, gen: 1 }, { ...update, gen: 2 }, 2)).toBeNull();
  });

  it('does not replay fx when the snapshot is the newest state', () => {
    const { snapshot, update } = startPair();
    const resync = { ...snapshot, seq: update.seq, resync: true };
    const message = buildReplaySnapshot(resync, update, lobby, 1, update.seq, null);
    expect(message).toEqual(resync);
    expect('replayFx' in (message ?? {})).toBe(false);
  });

  it('does not replay fx when only a snapshot exists', () => {
    const { snapshot } = startPair();
    const message = buildReplaySnapshot(snapshot, null, lobby, 1, snapshot.seq, null);
    expect(message).not.toBeNull();
    expect('replayFx' in (message ?? {})).toBe(false);
  });
});