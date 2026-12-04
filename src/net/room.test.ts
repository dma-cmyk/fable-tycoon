import { describe, expect, it } from 'vitest';
import type { Action, Fx, GameState } from '../core/types';
import { actorOf, cpuDecide } from '../core/engine';
import { GAME_DATA } from '../data/index';
import type { AllowedYears, ChatLine, ClientMsg, PublicState, Report, ServerMsg } from './protocol';
import { COMM, PROTOCOL_VERSION } from './protocol';
import { fxDuration, RoomController } from './room';
import { routineFxDuration } from '../core/fxPacing';
import { FX_MS } from './session-types';
import type { RoomDeps } from './room';

// ---------------------------------------------------------------- fake clock / harness

class FakeClock {
  nowMs: number;
  private readonly timers = new Map<number, { at: number; fn: () => void }>();
  private nextId = 1;

  constructor(start = 1_000_000) {
    this.nowMs = start;
  }

  now = (): number => this.nowMs;

  setTimer = (ms: number, fn: () => void): number => {
    const id = this.nextId++;
    this.timers.set(id, { at: this.nowMs + Math.max(0, ms), fn });
    return id;
  };

  clearTimer = (handle: unknown): void => {
    if (typeof handle === 'number') this.timers.delete(handle);
  };

  get pending(): number {
    return this.timers.size;
  }

  advance(ms: number): void {
    const target = this.nowMs + ms;
    let guard = 0;
    for (;;) {
      let bestId: number | null = null;
      let bestAt = Number.POSITIVE_INFINITY;
      let best: { at: number; fn: () => void } | null = null;
      for (const [id, timer] of this.timers) {
        if (timer.at <= target && (timer.at < bestAt || (timer.at === bestAt && bestId !== null && id < bestId))) {
          best = timer;
          bestAt = timer.at;
          bestId = id;
        }
      }
      if (best === null || bestId === null) break;
      this.timers.delete(bestId);
      this.nowMs = Math.max(this.nowMs, best.at);
      best.fn();
      guard += 1;
      if (guard > 20_000) throw new Error('fake clock runaway');
    }
    this.nowMs = target;
  }
}

interface Sent {
  connId: string;
  msg: ServerMsg;
}

interface Harness {
  clock: FakeClock;
  room: RoomController;
  sent: Sent[];
  broadcasts: ServerMsg[];
  reports: (Report & { room: string; recentChat: ChatLine[] })[];
  accepted: { target: number; reporter: number }[];
  deps: RoomDeps;
}

function makeHarness(overrides: Partial<RoomDeps> = {}): Harness {
  const clock = new FakeClock();
  let randomCounter = 0;
  const sent: Sent[] = [];
  const broadcasts: ServerMsg[] = [];
  const reports: (Report & { room: string; recentChat: ChatLine[] })[] = [];
  const accepted: { target: number; reporter: number }[] = [];
  const deps: RoomDeps = {
    roomId: 'ROOM01',
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    randomInt: (n: number) => {
      randomCounter += 1;
      return (randomCounter * 7919) % Math.max(1, n);
    },
    data: GAME_DATA,
    send: (connId, msg) => sent.push({ connId, msg }),
    broadcast: (msg) => broadcasts.push(msg),
    report: (report) => reports.push(report),
    reportAccepted: (target, reporter) => accepted.push({ target, reporter }),
    ...overrides,
  };
  const room = new RoomController(deps);
  return { clock, room, sent, broadcasts, reports, accepted, deps };
}

function latest<T extends ServerMsg['t']>(messages: readonly ServerMsg[], type: T): Extract<ServerMsg, { t: T }> | undefined {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg.t === type) return msg as Extract<ServerMsg, { t: T }>;
  }
  return undefined;
}

function sentOf<T extends ServerMsg['t']>(
  harness: Harness,
  connId: string,
  type: T,
): Extract<ServerMsg, { t: T }> | undefined {
  for (let i = harness.sent.length - 1; i >= 0; i -= 1) {
    const entry = harness.sent[i];
    if (entry.connId === connId && entry.msg.t === type) {
      return entry.msg as Extract<ServerMsg, { t: T }>;
    }
  }
  return undefined;
}

function errorsOf(harness: Harness, connId: string): string[] {
  return harness.sent
    .filter((entry) => entry.connId === connId && entry.msg.t === 'error')
    .map((entry) => (entry.msg as Extract<ServerMsg, { t: 'error' }>).code);
}

function join(harness: Harness, conn: string, seat: number, characterId: string, name = conn): string {
  harness.room.connect(conn);
  harness.room.message(conn, {
    t: 'hello',
    v: PROTOCOL_VERSION,
    roomId: 'ROOM01',
    name,
  });
  harness.room.message(conn, { t: 'take_seat', index: seat });
  harness.room.message(conn, { t: 'pick_character', characterId });
  const welcome = sentOf(harness, conn, 'welcome');
  if (!welcome) throw new Error('welcome missing');
  return welcome.token;
}

interface Started {
  snapshot: Extract<ServerMsg, { t: 'snapshot' }>;
  state: PublicState;
  seq: number;
  tokenA: string;
  tokenB: string;
}

function startTwoHumans(
  harness: Harness,
  options: { years?: AllowedYears; turnSeconds?: number; characters?: [string, string] } = {},
): Started {
  const tokenA = join(harness, 'a', 0, options.characters?.[0] ?? 'momotaro', 'あリス');
  const tokenB = join(harness, 'b', 1, options.characters?.[1] ?? 'alice', 'ぼリス');
  harness.room.message('a', {
    t: 'settings',
    settings: {
      years: (options.years ?? 1) as AllowedYears,
      turnSeconds: options.turnSeconds ?? 0,
    },
  });
  harness.room.message('a', { t: 'start' });
  const snapshot = latest(harness.broadcasts, 'snapshot');
  if (!snapshot) {
    throw new Error(
      `game did not start: ${JSON.stringify(harness.sent.slice(-8).map((entry) => entry.msg))}`,
    );
  }
  const initial = latest(harness.broadcasts, 'update');
  return {
    snapshot,
    state: initial?.state ?? snapshot.state,
    seq: initial?.seq ?? snapshot.seq,
    tokenA,
    tokenB,
  };
}

function act(harness: Harness, conn: string, seq: number, action: Action): Extract<ServerMsg, { t: 'update' }> {
  harness.room.message(conn, { t: 'action', seq, action });
  const update = latest(harness.broadcasts, 'update');
  if (!update) throw new Error('update missing');
  return update;
}

/** Two human clients (a, b) plus a CPU on seat 2: a CPU decision can run while both are connected. */
function startTwoHumansAndCpu(harness: Harness): Started {
  const tokenA = join(harness, 'a', 0, 'momotaro', 'あリス');
  const tokenB = join(harness, 'b', 1, 'alice', 'ぼリス');
  harness.room.message('a', { t: 'set_seat', index: 2, kind: 'cpu', cpuLevel: 2 });
  harness.room.message('a', { t: 'pick_character', characterId: 'kaguya', seat: 2 });
  harness.room.message('a', { t: 'settings', settings: { years: 1 as AllowedYears, turnSeconds: 0 } });
  harness.room.message('a', { t: 'start' });
  const snapshot = latest(harness.broadcasts, 'snapshot');
  if (!snapshot) throw new Error('game did not start');
  const initial = latest(harness.broadcasts, 'update');
  return {
    snapshot,
    state: initial?.state ?? snapshot.state,
    seq: initial?.seq ?? snapshot.seq,
    tokenA,
    tokenB,
  };
}

/**
 * Plays until seat 2 (CPU) gets the turn. `report` lists the clients that report every update as
 * presented; only those count as caught up for the early release. Returns the handover update and
 * the CPU task as scheduled at that moment.
 */
function playUntilCpuTurn(
  harness: Harness,
  started: Started,
  report: readonly string[],
): { update: Extract<ServerMsg, { t: 'update' }>; seq: number; fxMs: number; cpuAt: number } {
  let state = started.state;
  let seq = started.seq;
  for (let guard = 0; guard < 500; guard += 1) {
    for (const conn of report) harness.room.message(conn, { t: 'progress', seq });
    if (actorOf(state) === 2) {
      const update = latest(harness.broadcasts, 'update');
      if (!update) throw new Error('update missing');
      const task = harness.room.debugSnapshot().tasks.find((entry) => entry.key === 'cpu');
      if (!task) throw new Error('cpu task missing');
      return { update, seq, fxMs: harness.room.turnFxBudgetMs, cpuAt: task.at };
    }
    const actor = actorOf(state);
    if (actor !== 0 && actor !== 1) throw new Error(`unexpected actor ${String(actor)}`);
    const update = act(harness, actor === 0 ? 'a' : 'b', seq, cpuDecide(GAME_DATA, state as GameState));
    state = update.state;
    seq = update.seq;
  }
  throw new Error('CPU seat never became the actor');
}

function savedCpuTask(json: string): { key: string; at: number } | null {
  const parsed: unknown = JSON.parse(json);
  if (!parsed || typeof parsed !== 'object' || !('tasks' in parsed) || !Array.isArray(parsed.tasks)) return null;
  for (const task of parsed.tasks) {
    if (!task || typeof task !== 'object' || !('key' in task) || task.key !== 'cpu') continue;
    if (!('at' in task) || typeof task.at !== 'number') continue;
    return { key: 'cpu', at: task.at };
  }
  return null;
}

function drive(
  harness: Harness,
  state: PublicState,
  seq: number,
  connForSeat: (seat: number) => string,
  limit = 50_000,
): { state: PublicState; seq: number; steps: number } {
  let current = state;
  let currentSeq = seq;
  let steps = 0;
  while (current.phase.t !== 'game_over') {
    const actor = actorOf(current);
    if (actor === null) throw new Error('actor missing');
    const action = cpuDecide(GAME_DATA, current as GameState);
    const update = act(harness, connForSeat(actor), currentSeq, action);
    current = update.state;
    currentSeq = update.seq;
    steps += 1;
    if (steps > limit) throw new Error('game did not finish');
  }
  return { state: current, seq: currentSeq, steps };
}

// ---------------------------------------------------------------- lobby

describe('RoomController lobby', () => {
  it('lets two humans claim seats, rejects duplicate characters and starts a game', () => {
    const harness = makeHarness();
    const token = join(harness, 'a', 0, 'momotaro');
    expect(token.length).toBeGreaterThan(8);

    const welcome = sentOf(harness, 'a', 'welcome');
    expect(welcome?.seat).toBe(0);
    expect(welcome?.lobby.seats[0].kind).toBe('human');
    expect(welcome?.lobby.seats[0].isHost).toBe(true);

    harness.room.connect('b');
    harness.room.message('b', { t: 'hello', v: PROTOCOL_VERSION, roomId: 'ROOM01', name: 'B' });
    harness.room.message('b', { t: 'take_seat', index: 1 });
    harness.room.message('b', { t: 'pick_character', characterId: 'momotaro' });
    expect(errorsOf(harness, 'b')).toContain('character_taken');

    harness.room.message('b', { t: 'pick_character', characterId: 'alice' });
    const lobby = latest(harness.broadcasts, 'lobby')?.lobby;
    expect(lobby?.seats[1].characterId).toBe('alice');

    // A lost welcome is recoverable: repeating take_seat re-sends the welcome for the same seat.
    harness.room.message('b', { t: 'take_seat', index: 1 });
    expect(sentOf(harness, 'b', 'welcome')?.seat).toBe(1);
    expect(errorsOf(harness, 'b')).not.toContain('bad_request');

    harness.room.message('a', { t: 'start' });
    const snapshot = latest(harness.broadcasts, 'snapshot');
    expect(snapshot?.state.players.map((player) => player.characterId)).toEqual([
      'momotaro',
      'alice',
    ]);
    expect(snapshot?.seq).toBe(1);
    expect(snapshot?.lobby.status).toBe('playing');
    const initialFx = latest(harness.broadcasts, 'update');
    expect(initialFx?.seq).toBe(2);
    expect(initialFx?.fx.length).toBeGreaterThan(0);
  });

  it('enforces host-only settings and start conditions', () => {
    const harness = makeHarness();
    join(harness, 'a', 0, 'momotaro');
    harness.room.connect('b');
    harness.room.message('b', { t: 'hello', v: PROTOCOL_VERSION, roomId: 'ROOM01', name: 'B' });
    harness.room.message('b', { t: 'take_seat', index: 1 });
    harness.room.message('b', { t: 'settings', settings: { years: 5 } });
    expect(errorsOf(harness, 'b')).toContain('not_host');
    harness.room.message('b', { t: 'start' });
    expect(errorsOf(harness, 'b')).toContain('not_host');
    harness.room.message('a', { t: 'settings', settings: { years: 2 as AllowedYears } });
    expect(errorsOf(harness, 'a')).toContain('bad_request');
    harness.room.message('a', { t: 'settings', settings: { years: 20 } });
    expect(latest(harness.broadcasts, 'lobby')?.lobby.settings.years).toBe(20);
    expect(harness.broadcasts.some((msg) => msg.t === 'snapshot')).toBe(false);
  });

  it('migrates the host when the host disconnects or leaves', () => {
    const harness = makeHarness();
    join(harness, 'a', 0, 'momotaro');
    join(harness, 'b', 1, 'alice');
    harness.room.disconnect('a');
    const lobby = latest(harness.broadcasts, 'lobby')?.lobby;
    expect(lobby?.seats[1].isHost).toBe(true);
    expect(lobby?.seats[0].connected).toBe(false);
    harness.room.message('b', { t: 'settings', settings: { years: 1 } });
    expect(errorsOf(harness, 'b')).not.toContain('not_host');
  });
});

// ---------------------------------------------------------------- turn validation

describe('RoomController actions', () => {
  it('rejects an action from the non-acting seat and a stale seq', () => {
    const harness = makeHarness();
    const started = startTwoHumans(harness);
    harness.room.message('b', { t: 'action', seq: started.seq, action: { t: 'roll' } });
    expect(errorsOf(harness, 'b')).toContain('not_your_turn');
    harness.room.message('a', { t: 'action', seq: 999, action: { t: 'roll' } });
    expect(errorsOf(harness, 'a')).toContain('stale');
    const update = act(harness, 'a', started.seq, { t: 'roll' });
    expect(update.seq).toBe(started.seq + 1);
    expect(update.by).toBe(0);
    expect(update.state.phase.t).toBe('choose_dest');
  });

  it('times out a human turn into autoplay and includes fx in the update', () => {
    const harness = makeHarness();
    const started = startTwoHumans(harness, { turnSeconds: 20 });
    expect(started.snapshot.deadline).not.toBeNull();
    const before = started.seq;
    harness.clock.advance((started.snapshot.deadline as number) - harness.clock.now());
    const update = latest(harness.broadcasts, 'update');
    expect(update?.seq).toBe(before + 1);
    expect(update?.fx.length).toBeGreaterThan(0);
    expect(harness.broadcasts.some((msg) => msg.t === 'system' && msg.text.includes('時間切れ'))).toBe(true);
    const lobby = latest(harness.broadcasts, 'lobby')?.lobby;
    expect(lobby?.seats[0].autoplay).toBe(true);
  });
});

// ---------------------------------------------------------------- disconnect / reconnect

describe('RoomController reconnect and replacement', () => {
  it('gives a disconnected actor 15s of grace, autoplays, then replaces it with CPU after 120s', () => {
    const harness = makeHarness();
    startTwoHumans(harness, { years: 10, turnSeconds: 0 });
    const disconnectedAt = harness.clock.now();
    harness.room.disconnect('a');
    expect(harness.broadcasts.some((msg) => msg.t === 'system' && msg.text.includes('切断'))).toBe(true);
    const beforeGrace = latest(harness.broadcasts, 'update')?.seq;
    harness.clock.advance(14_000);
    expect(latest(harness.broadcasts, 'update')?.seq).toBe(beforeGrace);
    harness.clock.advance(1_500);
    expect(latest(harness.broadcasts, 'update')?.seq).toBeGreaterThan(beforeGrace ?? 0);
    expect(latest(harness.broadcasts, 'lobby')?.lobby.seats[0].autoplay).toBe(true);

    harness.clock.advance(disconnectedAt + 120_000 - harness.clock.now());
    const lobby = latest(harness.broadcasts, 'lobby')?.lobby;
    expect(lobby?.seats[0].kind).toBe('cpu');
    expect(harness.broadcasts.some((msg) => msg.t === 'system' && msg.text.includes('120'))).toBe(true);
  });

  it('reconnects with the seat token to the same seat and receives a snapshot', () => {
    const harness = makeHarness();
    const started = startTwoHumans(harness);
    harness.room.disconnect('a');
    harness.room.connect('a2');
    harness.room.message('a2', {
      t: 'hello',
      v: PROTOCOL_VERSION,
      roomId: 'ROOM01',
      name: 'A',
      token: started.tokenA,
    });
    const welcome = sentOf(harness, 'a2', 'welcome');
    expect(welcome?.seat).toBe(0);
    const snapshot = sentOf(harness, 'a2', 'snapshot');
    expect(snapshot?.seq).toBe(started.seq);
    expect(snapshot?.state.players[0].characterId).toBe('momotaro');

    const action = act(harness, 'a2', snapshot?.seq ?? 0, { t: 'roll' });
    expect(action.by).toBe(0);
  });

  it('binds a seat to the newest connection and rejects the old socket', () => {
    const harness = makeHarness();
    const started = startTwoHumans(harness);
    harness.room.connect('a2');
    harness.room.message('a2', {
      t: 'hello',
      v: PROTOCOL_VERSION,
      roomId: 'ROOM01',
      name: 'A',
      token: started.tokenA,
    });
    harness.room.message('a', { t: 'action', seq: started.seq, action: { t: 'roll' } });
    expect(errorsOf(harness, 'a')).toContain('not_your_turn');
    const update = act(harness, 'a2', started.seq, { t: 'roll' });
    expect(update.by).toBe(0);
  });

  it('immediately converts a leaving human seat to CPU while keeping assets', () => {
    const harness = makeHarness();
    const started = startTwoHumans(harness);
    const cash = started.state.players[0].cash;
    harness.room.message('a', { t: 'leave' });
    const lobby = latest(harness.broadcasts, 'lobby')?.lobby;
    expect(lobby?.seats[0].kind).toBe('cpu');
    expect(lobby?.seats[0].characterId).toBe('momotaro');
    const after = harness.room.publicState();
    expect(after?.players[0].cash).toBe(cash);
  });

  it('uses an unknown token for the fresh connection but does not restore a seat', () => {
    const harness = makeHarness();
    startTwoHumans(harness);
    harness.room.connect('x');
    harness.room.message('x', { t: 'hello', v: PROTOCOL_VERSION, roomId: 'ROOM01', name: 'X', token: 'NOPE' });
    const welcome = sentOf(harness, 'x', 'welcome');
    expect(welcome?.seat).toBeNull();
    expect(welcome?.token).toBe('NOPE'); // becomes this connection's token for a future seat claim
  });
});

// ---------------------------------------------------------------- chat / emotes / reports

describe('RoomController communication', () => {
  it('rate-limits chat, drops duplicate text and filters URLs / NG words', () => {
    const harness = makeHarness();
    join(harness, 'a', 0, 'momotaro');
    for (let i = 0; i < COMM.chatBurst; i += 1) {
      harness.room.message('a', { t: 'chat', text: `hello ${i}` });
    }
    harness.room.message('a', { t: 'chat', text: 'one too many' });
    expect(errorsOf(harness, 'a')).toContain('rate_limited');
    const chats = harness.broadcasts.filter(
      (msg): msg is Extract<ServerMsg, { t: 'chat' }> => msg.t === 'chat',
    );
    expect(chats.length).toBe(COMM.chatBurst);

    harness.clock.advance(COMM.chatMinIntervalMs + 100);
    harness.room.message('a', { t: 'chat', text: 'hello 2' });
    expect(
      harness.broadcasts.filter((msg) => msg.t === 'chat').length,
    ).toBe(COMM.chatBurst); // duplicate within 10s

    harness.clock.advance(COMM.duplicateWindowMs + 100);
    harness.room.message('a', { t: 'chat', text: 'hello 2' });
    harness.room.message('a', {
      t: 'chat',
      text: '死ね https://example.com/a?b=c',
    });
    const filtered = latest(harness.broadcasts, 'chat')?.line;
    expect(filtered?.text).toContain('[URL]');
    expect(filtered?.text).not.toContain('死ね');
    expect(filtered?.text).toContain('＊');

    const before = harness.broadcasts.filter((msg) => msg.t === 'chat').length;
    harness.clock.advance(2_000);
    harness.room.message('a', { t: 'chat', text: 'ＡＢＣ１２３' });
    expect(harness.broadcasts.filter((msg) => msg.t === 'chat').length).toBe(before + 1);
    harness.clock.advance(2_000);
    harness.room.message('a', { t: 'chat', text: 'a b c 1 2 3' });
    expect(harness.broadcasts.filter((msg) => msg.t === 'chat').length).toBe(before + 1);
    harness.clock.advance(2_000);
    harness.room.message('a', {
      t: 'chat',
      text: 'ｈｔｔｐｓ：／／ｅｘａｍｐｌｅ．ｃｏｍ 死ね',
    });
    const normalized = latest(harness.broadcasts, 'chat')?.line.text ?? '';
    expect(normalized).toContain('[URL]');
    expect(normalized).not.toContain('死ね');
    expect(normalized).toContain('＊');
  });

  it('enforces per-emote cooldown, unique ownership and target validation', () => {
    const harness = makeHarness();
    join(harness, 'a', 0, 'momotaro');
    join(harness, 'b', 1, 'alice');
    harness.room.message('a', { t: 'emote', emoteId: 'u_alice' });
    expect(errorsOf(harness, 'a')).toContain('bad_request');
    harness.room.message('a', { t: 'emote', emoteId: 'u_momotaro' });
    expect(errorsOf(harness, 'a')).toContain('bad_request'); // targeted without target
    harness.room.message('a', { t: 'emote', emoteId: 'u_momotaro', target: 2 });
    expect(errorsOf(harness, 'a')).toContain('bad_request'); // open seat
    harness.room.message('a', { t: 'emote', emoteId: 'u_momotaro', target: 1 });
    const emotes = () =>
      harness.broadcasts.filter(
        (msg): msg is Extract<ServerMsg, { t: 'emote' }> => msg.t === 'emote',
      );
    expect(emotes().length).toBe(1);
    const firstId = emotes()[0].emote.id;

    // A lost packet is recovered by repeating the identical request: the SAME event is re-broadcast
    // (receivers drop the duplicate by id) and no cooldown token is spent or error shown.
    harness.clock.advance(800);
    harness.room.message('a', { t: 'emote', emoteId: 'u_momotaro', target: 1 });
    expect(emotes().map((msg) => msg.emote.id)).toEqual([firstId, firstId]);
    expect(errorsOf(harness, 'a')).not.toContain('rate_limited');

    // Outside the resend window but inside the cooldown: a deliberate repeat is rate-limited.
    harness.clock.advance(3_000);
    harness.room.message('a', { t: 'emote', emoteId: 'u_momotaro', target: 1 });
    expect(errorsOf(harness, 'a')).toContain('rate_limited');
    expect(emotes().length).toBe(2);

    harness.clock.advance(9_500);
    harness.room.message('a', { t: 'emote', emoteId: 'u_momotaro', target: 1 });
    expect(emotes().length).toBe(3);
    expect(emotes()[2].emote.id).toBe(firstId + 1);

    harness.clock.advance(13_000);
    harness.room.message('b', { t: 'emote', emoteId: 'u_alice' });
    expect(emotes().length).toBe(4);

    harness.clock.advance(3_100);
    harness.room.message('a', { t: 'emote', emoteId: 'joy' });
    const joyId = emotes().at(-1)?.emote.id;
    harness.room.message('a', { t: 'emote', emoteId: 'joy' });
    expect(emotes().slice(-2).map((msg) => msg.emote.id)).toEqual([joyId, joyId]);

    // Just outside the resend window but inside the 3 s 'joy' cooldown: rate-limited, no broadcast.
    const errorsBefore = errorsOf(harness, 'a').length;
    harness.clock.advance(2_900);
    harness.room.message('a', { t: 'emote', emoteId: 'joy' });
    expect(errorsOf(harness, 'a').length).toBe(errorsBefore + 1);
    expect(errorsOf(harness, 'a').at(-1)).toBe('rate_limited');
    expect(emotes()).toHaveLength(6);
  });

  it('flags a seat after two distinct reporters and stores report evidence', () => {
    const harness = makeHarness();
    join(harness, 'a', 0, 'momotaro');
    join(harness, 'b', 1, 'alice');
    const tokenC = join(harness, 'c', 2, 'sinbad');
    harness.clock.advance(5_000);
    harness.room.message('c', { t: 'chat', text: '通報テスト' });
    harness.room.message('a', { t: 'report', seat: 2, reason: 'spam' });
    expect(harness.reports.length).toBe(1);
    expect(harness.reports[0].recentChat.map((line) => line.text)).toContain('通報テスト');
    expect(harness.broadcasts.some((msg) => msg.t === 'flag')).toBe(false);

    harness.room.message('b', { t: 'report', seat: 2, reason: 'abuse' });
    expect(harness.broadcasts.some((msg) => msg.t === 'flag' && msg.seat === 2)).toBe(true);
    expect(latest(harness.broadcasts, 'lobby')?.lobby.seats[2].flagged).toBe(true);
    expect(harness.reports.length).toBe(2);
    // The replication hook fires only for accepted reports (never for rejected ones).
    expect(harness.accepted).toEqual([
      { target: 2, reporter: 0 },
      { target: 2, reporter: 1 },
    ]);
    const rejectedBefore = harness.accepted.length;
    harness.room.message('a', { t: 'report', seat: 0, reason: 'spam' }); // self-report
    harness.room.message('a', { t: 'report', seat: 3, reason: 'spam' }); // empty seat
    harness.room.message('a', { t: 'report', seat: 1, reason: 'nope' as never }); // bad reason
    expect(harness.accepted.length).toBe(rejectedBefore);

    harness.room.disconnect('c');
    harness.room.connect('c2');
    harness.room.message('c2', {
      t: 'hello',
      v: PROTOCOL_VERSION,
      roomId: 'ROOM01',
      name: 'C',
      token: tokenC,
    });
    expect(sentOf(harness, 'c2', 'welcome')?.lobby.seats[2].flagged).toBe(true);
  });
});

// ---------------------------------------------------------------- full game / persistence

describe('RoomController full game', () => {
  it('plays a full year with two human clients driven by cpuDecide', () => {
    const harness = makeHarness();
    const started = startTwoHumans(harness, { years: 1, turnSeconds: 0 });
    const result = drive(harness, started.state, started.seq, (seat) => (seat === 0 ? 'a' : 'b'));
    expect(result.state.phase.t).toBe('game_over');
    if (result.state.phase.t === 'game_over') {
      expect(result.state.phase.ranking.length).toBe(2);
    }
    expect(result.steps).toBeGreaterThan(20);
    const updates = harness.broadcasts.filter((msg) => msg.t === 'update');
    expect(updates[updates.length - 1].seq).toBe(result.seq);
    expect(harness.room.roomStatus).toBe('finished');
  });

  it('serializes and restores mid-game so both rooms finish identically', () => {
    const harnessA = makeHarness();
    const started = startTwoHumans(harnessA, { years: 1, turnSeconds: 0 });
    let state = started.state;
    let seq = started.seq;
    for (let i = 0; i < 24; i += 1) {
      const actor = actorOf(state);
      if (actor === null || state.phase.t === 'game_over') break;
      const update = act(harnessA, actor === 0 ? 'a' : 'b', seq, cpuDecide(GAME_DATA, state as GameState));
      state = update.state;
      seq = update.seq;
    }

    const json = harnessA.room.serialize();
    const clockB = new FakeClock(harnessA.clock.now());
    let counterB = 0;
    const harnessB: Harness = {
      clock: clockB,
      room: undefined as unknown as RoomController,
      sent: [],
      broadcasts: [],
      reports: [],
      accepted: [],
      deps: undefined as unknown as RoomDeps,
    };
    harnessB.deps = {
      roomId: 'ROOM01',
      now: clockB.now,
      setTimer: clockB.setTimer,
      clearTimer: clockB.clearTimer,
      randomInt: (n) => {
        counterB += 1;
        return (counterB * 7919) % Math.max(1, n);
      },
      data: GAME_DATA,
      send: (connId, msg) => harnessB.sent.push({ connId, msg }),
      broadcast: (msg) => harnessB.broadcasts.push(msg),
    };
    harnessB.room = RoomController.restore(json, harnessB.deps, { connections: true });
    expect(harnessB.room.publicState()).toEqual(state);

    const finishA = drive(harnessA, state, seq, (seat) => (seat === 0 ? 'a' : 'b'));
    const finishB = drive(harnessB, state, seq, (seat) => (seat === 0 ? 'a' : 'b'));
    expect(finishB.state).toEqual(finishA.state);
    expect(finishB.seq).toBe(finishA.seq);
  });

  it('paces CPU seats by fx duration plus 400ms', () => {
    const harness = makeHarness();
    join(harness, 'a', 0, 'momotaro');
    harness.room.message('a', { t: 'set_seat', index: 1, kind: 'cpu', cpuLevel: 2 });
    harness.room.message('a', { t: 'pick_character', characterId: 'alice', seat: 1 });
    harness.room.message('a', { t: 'start' });
    const snapshot = latest(harness.broadcasts, 'snapshot');
    if (!snapshot) throw new Error('missing snapshot');

    const initial = latest(harness.broadcasts, 'update');
    let state = initial?.state ?? snapshot.state;
    let seq = initial?.seq ?? snapshot.seq;
    let handover = initial;
    for (let i = 0; i < 100; i += 1) {
      if (actorOf(state) === 1) break;
      handover = act(harness, 'a', seq, cpuDecide(GAME_DATA, state as GameState));
      state = handover.state;
      seq = handover.seq;
    }
    expect(actorOf(state)).toBe(1);
    if (!handover) throw new Error('cpu handover missing');
    expect(handover.by).toBe(0);
    const delay =
      handover.fx.reduce(
        (sum, item) =>
          sum +
          routineFxDuration(fxDuration(item), item, {
            actor: handover.by,
            isCpu: (playerId: number | null | undefined) =>
              handover.state.players[playerId ?? -1]?.isCpu === true,
          }),
        0,
      ) + 400;
    harness.clock.advance(delay - 1);
    expect(latest(harness.broadcasts, 'update')).toBe(handover);
    harness.clock.advance(1);
    expect(latest(harness.broadcasts, 'update')?.by).toBe(1);
  });

  it('budgets a local じっくり room with the calm tier, so its CPU never runs ahead', () => {
    const harness = makeHarness({ tempoLevel: 'calm' });
    join(harness, 'a', 0, 'momotaro');
    harness.room.message('a', { t: 'set_seat', index: 1, kind: 'cpu', cpuLevel: 2 });
    harness.room.message('a', { t: 'pick_character', characterId: 'alice', seat: 1 });
    harness.room.message('a', { t: 'start' });
    const snapshot = latest(harness.broadcasts, 'snapshot');
    if (!snapshot) throw new Error('missing snapshot');
    const initial = latest(harness.broadcasts, 'update');
    let state = initial?.state ?? snapshot.state;
    let seq = initial?.seq ?? snapshot.seq;
    let handover = initial;
    for (let i = 0; i < 100; i += 1) {
      if (actorOf(state) === 1) break;
      handover = act(harness, 'a', seq, cpuDecide(GAME_DATA, state as GameState));
      state = handover.state;
      seq = handover.seq;
    }
    expect(actorOf(state)).toBe(1);
    if (!handover) throw new Error('cpu handover missing');
    const calmBudget = handover.fx.reduce(
      (sum, item) =>
        sum +
        routineFxDuration(fxDuration(item), item, {
          actor: handover.by,
          isCpu: (playerId: number | null | undefined) =>
            handover.state.players[playerId ?? -1]?.isCpu === true,
          level: 'calm',
        }),
      0,
    );
    // The room schedules the CPU with the player's じっくり tier (the old code used 'calm' = 3x).
    expect(harness.room.turnFxBudgetMs).toBe(calmBudget);
  });

  it('starts a CPU decision as soon as every client has presented the update', () => {
    const harness = makeHarness();
    join(harness, 'a', 0, 'momotaro');
    harness.room.message('a', { t: 'set_seat', index: 1, kind: 'cpu', cpuLevel: 2 });
    harness.room.message('a', { t: 'pick_character', characterId: 'alice', seat: 1 });
    harness.room.message('a', { t: 'start' });
    const snapshot = latest(harness.broadcasts, 'snapshot');
    if (!snapshot) throw new Error('missing snapshot');

    const initial = latest(harness.broadcasts, 'update');
    let state = initial?.state ?? snapshot.state;
    let seq = initial?.seq ?? snapshot.seq;
    let handover = initial;
    for (let i = 0; i < 100; i += 1) {
      if (actorOf(state) === 1) break;
      handover = act(harness, 'a', seq, cpuDecide(GAME_DATA, state as GameState));
      state = handover.state;
      seq = handover.seq;
      // The human's screen presents each update as it is produced.
      harness.room.message('a', { t: 'progress', seq });
    }
    expect(actorOf(state)).toBe(1);
    if (!handover) throw new Error('cpu handover missing');
    const budget =
      handover.fx.reduce(
        (sum, item) =>
          sum +
          routineFxDuration(fxDuration(item), item, {
            actor: handover.by,
            isCpu: (playerId: number | null | undefined) =>
              handover.state.players[playerId ?? -1]?.isCpu === true,
          }),
        0,
      ) + 400;
    // The human reports the handover as presented; the room must not sit out the (longer)
    // estimate: the CPU thinks for the normal 400 ms and acts.
    harness.room.message('a', { t: 'progress', seq: handover.seq });
    harness.clock.advance(399);
    expect(latest(harness.broadcasts, 'update')).toBe(handover);
    harness.clock.advance(1);
    expect(latest(harness.broadcasts, 'update')?.by).toBe(1);
    expect(budget).toBeGreaterThan(400);
  });

  it('keeps the full CPU budget when no client reports what it presented', () => {
    const harness = makeHarness();
    join(harness, 'a', 0, 'momotaro');
    harness.room.message('a', { t: 'set_seat', index: 1, kind: 'cpu', cpuLevel: 2 });
    harness.room.message('a', { t: 'pick_character', characterId: 'alice', seat: 1 });
    harness.room.message('a', { t: 'start' });
    const snapshot = latest(harness.broadcasts, 'snapshot');
    if (!snapshot) throw new Error('missing snapshot');

    const initial = latest(harness.broadcasts, 'update');
    let state = initial?.state ?? snapshot.state;
    let seq = initial?.seq ?? snapshot.seq;
    let handover = initial;
    for (let i = 0; i < 100; i += 1) {
      if (actorOf(state) === 1) break;
      handover = act(harness, 'a', seq, cpuDecide(GAME_DATA, state as GameState));
      state = handover.state;
      seq = handover.seq;
    }
    if (!handover) throw new Error('cpu handover missing');
    // No `progress` report at all: the estimate stays the only clock (old behaviour).
    harness.clock.advance(401);
    expect(latest(harness.broadcasts, 'update')).toBe(handover);
  });

  it('holds a CPU decision in 一歩ずつ until the local viewer reports presenting it', () => {
    const harness = makeHarness({ tempoLevel: 'step' });
    join(harness, 'a', 0, 'momotaro');
    harness.room.message('a', { t: 'set_seat', index: 1, kind: 'cpu', cpuLevel: 2 });
    harness.room.message('a', { t: 'pick_character', characterId: 'alice', seat: 1 });
    harness.room.message('a', { t: 'start' });
    const snapshot = latest(harness.broadcasts, 'snapshot');
    if (!snapshot) throw new Error('missing snapshot');

    const initial = latest(harness.broadcasts, 'update');
    let state = initial?.state ?? snapshot.state;
    let seq = initial?.seq ?? snapshot.seq;
    let handover = initial;
    for (let i = 0; i < 100; i += 1) {
      if (actorOf(state) === 1) break;
      handover = act(harness, 'a', seq, cpuDecide(GAME_DATA, state as GameState));
      state = handover.state;
      seq = handover.seq;
    }
    expect(actorOf(state)).toBe(1);
    if (!handover) throw new Error('cpu handover missing');

    // No `cpu` task at all: the room waits for the local viewer, not for a wall clock.
    expect(harness.room.debugSnapshot().tasks.some((task) => task.key === 'cpu')).toBe(false);
    harness.clock.advance(10 * 60_000);
    expect(latest(harness.broadcasts, 'update')).toBe(handover);

    // Presenting the update arms the CPU's normal beat delay, and only then.
    harness.room.message('a', { t: 'progress', seq: handover.seq });
    const task = harness.room.debugSnapshot().tasks.find((entry) => entry.key === 'cpu');
    expect(task?.at).toBe(harness.clock.nowMs + 400);
    harness.clock.advance(399);
    expect(latest(harness.broadcasts, 'update')).toBe(handover);
    harness.clock.advance(1);
    expect(latest(harness.broadcasts, 'update')?.by).toBe(1);
  });

  it('restores a step hold from a save, so a reload still waits for the viewer', () => {
    const harness = makeHarness({ tempoLevel: 'step' });
    join(harness, 'a', 0, 'momotaro');
    harness.room.message('a', { t: 'set_seat', index: 1, kind: 'cpu', cpuLevel: 2 });
    harness.room.message('a', { t: 'pick_character', characterId: 'alice', seat: 1 });
    harness.room.message('a', { t: 'start' });
    const snapshot = latest(harness.broadcasts, 'snapshot');
    if (!snapshot) throw new Error('missing snapshot');
    let state = latest(harness.broadcasts, 'update')?.state ?? snapshot.state;
    let seq = latest(harness.broadcasts, 'update')?.seq ?? snapshot.seq;
    let handover = latest(harness.broadcasts, 'update');
    for (let i = 0; i < 100; i += 1) {
      if (actorOf(state) === 1) break;
      handover = act(harness, 'a', seq, cpuDecide(GAME_DATA, state as GameState));
      state = handover.state;
      seq = handover.seq;
    }
    if (!handover) throw new Error('cpu handover missing');
    expect(harness.room.debugSnapshot().tasks.some((task) => task.key === 'cpu')).toBe(false);

    const saved = harness.room.serialize();
    const resumed = makeHarness({ tempoLevel: 'step' });
    resumed.room = RoomController.restore(saved, resumed.deps, { connections: true });
    expect(resumed.room.debugSnapshot().tasks.some((task) => task.key === 'cpu')).toBe(false);

    // The reloaded screen applies the snapshot and reports it; only then does the CPU get a task.
    resumed.room.message('a', { t: 'progress', seq: handover.seq });
    const task = resumed.room.debugSnapshot().tasks.find((entry) => entry.key === 'cpu');
    expect(task?.at).toBe(resumed.clock.nowMs + 400);
  });

  it('serializes a fallback CPU task while step-held, so an older build cannot stall (R5)', () => {
    const harness = makeHarness({ tempoLevel: 'step' });
    join(harness, 'a', 0, 'momotaro');
    harness.room.message('a', { t: 'set_seat', index: 1, kind: 'cpu', cpuLevel: 2 });
    harness.room.message('a', { t: 'pick_character', characterId: 'alice', seat: 1 });
    harness.room.message('a', { t: 'start' });
    const snapshot = latest(harness.broadcasts, 'snapshot');
    if (!snapshot) throw new Error('missing snapshot');
    let state = latest(harness.broadcasts, 'update')?.state ?? snapshot.state;
    let seq = latest(harness.broadcasts, 'update')?.seq ?? snapshot.seq;
    let handover = latest(harness.broadcasts, 'update');
    for (let i = 0; i < 100; i += 1) {
      if (actorOf(state) === 1) break;
      handover = act(harness, 'a', seq, cpuDecide(GAME_DATA, state as GameState));
      state = handover.state;
      seq = handover.seq;
    }
    if (!handover) throw new Error('cpu handover missing');
    expect(harness.room.debugSnapshot().tasks.some((task) => task.key === 'cpu')).toBe(false);

    const saved = harness.room.serialize();
    const fallback = savedCpuTask(saved);
    expect(fallback).not.toBeNull();
    if (!fallback) throw new Error('fallback task missing');
    expect(fallback.at).toBeGreaterThan(harness.clock.nowMs);

    // Simulate a pre-step build: same save, but the room tier (no step hold) is used.
    const old = makeHarness();
    old.room = RoomController.restore(saved, old.deps, { connections: true });
    expect(old.room.debugSnapshot().tasks.some((task) => task.key === 'cpu')).toBe(true);
    old.clock.advance(Math.max(0, fallback.at - old.clock.nowMs) + 1);
    expect(latest(old.broadcasts, 'update')?.by).toBe(1);
  });

  it('keeps the step hold across a disconnect and re-hello (R6)', () => {
    const harness = makeHarness({ tempoLevel: 'step' });
    const token = join(harness, 'a', 0, 'momotaro');
    harness.room.message('a', { t: 'set_seat', index: 1, kind: 'cpu', cpuLevel: 2 });
    harness.room.message('a', { t: 'pick_character', characterId: 'alice', seat: 1 });
    harness.room.message('a', { t: 'start' });
    const snapshot = latest(harness.broadcasts, 'snapshot');
    if (!snapshot) throw new Error('missing snapshot');
    let state = latest(harness.broadcasts, 'update')?.state ?? snapshot.state;
    let seq = latest(harness.broadcasts, 'update')?.seq ?? snapshot.seq;
    let handover = latest(harness.broadcasts, 'update');
    for (let i = 0; i < 100; i += 1) {
      if (actorOf(state) === 1) break;
      handover = act(harness, 'a', seq, cpuDecide(GAME_DATA, state as GameState));
      state = handover.state;
      seq = handover.seq;
    }
    if (!handover) throw new Error('cpu handover missing');
    expect(harness.room.debugSnapshot().tasks.some((task) => task.key === 'cpu')).toBe(false);

    harness.room.disconnect('a');
    expect(harness.room.debugSnapshot().tasks.some((task) => task.key === 'cpu')).toBe(false);

    harness.room.connect('a2');
    harness.room.message('a2', {
      t: 'hello',
      v: PROTOCOL_VERSION,
      roomId: 'ROOM01',
      name: 'A',
      token,
    });
    expect(sentOf(harness, 'a2', 'welcome')?.seat).toBe(0);
    expect(harness.room.debugSnapshot().tasks.some((task) => task.key === 'cpu')).toBe(false);

    harness.room.message('a2', { t: 'progress', seq: handover.seq });
    const task = harness.room.debugSnapshot().tasks.find((entry) => entry.key === 'cpu');
    expect(task?.at).toBe(harness.clock.nowMs + 400);
  });

  it('withdraws an early CPU release when a seat reconnects behind the current decision', () => {
    const harness = makeHarness();
    const started = startTwoHumansAndCpu(harness);
    const handover = playUntilCpuTurn(harness, started, ['a', 'b']);
    // Both clients presented the handover: the CPU task was released to now + 400 ms, well before
    // the decision's own (longer) estimate.
    expect(handover.fxMs).toBeGreaterThan(1);
    expect(handover.cpuAt).toBe(harness.clock.nowMs + 400);

    // Seat 1 opens a new connection and rebinds its seat while the old socket is still alive
    // (bindReconnect, same as a reload). Its client starts again from the snapshot
    // (`playedSeq === null`), so it has not presented the decision: the CPU must not move on the
    // shortened deadline. This path does not re-arm the turn, so only the fire-time check saves it.
    harness.room.connect('b2');
    harness.room.message('b2', {
      t: 'hello',
      v: PROTOCOL_VERSION,
      roomId: 'ROOM01',
      name: 'B',
      token: started.tokenB,
    });
    expect(sentOf(harness, 'b2', 'welcome')?.seat).toBe(1);

    harness.clock.advance(401);
    expect(latest(harness.broadcasts, 'update')?.seq).toBe(handover.seq);
    // The original budget is restored: the CPU acts there, not earlier.
    harness.clock.advance(handover.fxMs - 1);
    expect(latest(harness.broadcasts, 'update')?.by).toBe(2);
  });

  it('releases the CPU as soon as the last unreported human disconnects', () => {
    const harness = makeHarness();
    const started = startTwoHumansAndCpu(harness);
    // Only seat 0 reports: seat 1 is behind, so the handover keeps the full budget.
    const handover = playUntilCpuTurn(harness, started, ['a']);
    expect(handover.fxMs).toBeGreaterThan(1);
    expect(handover.cpuAt).toBe(harness.clock.nowMs + handover.fxMs + 400);

    // The unreported seat disconnects; every remaining connected human (seat 0) has played, so
    // the CPU must act after its normal thinking delay, not after the full fx estimate.
    harness.room.disconnect('b');
    harness.clock.advance(401);
    expect(latest(harness.broadcasts, 'update')?.by).toBe(2);
  });

it('adopts a public snapshot, reseeds rng and marks the old host disconnected', () => {
    const harness = makeHarness();
    const started = startTwoHumans(harness);
    expect('rng' in started.snapshot.state).toBe(false);
    const pub = harness.room.publicSnapshot();
    expect(pub.seatKeys['0']).toBeTruthy();
    expect(pub.seatKeys['1']).toBeTruthy();

    const adoptedHarness = makeHarness();
    const adopted = RoomController.adopt({ ...pub, hostSeat: 1 }, adoptedHarness.deps);
    expect(adopted.currentSeq).toBe(pub.seq);
    expect(adopted.publicState()?.players).toEqual(pub.state?.players);
    expect(adopted.publicState()?.phase).toEqual(pub.state?.phase);
    expect(adopted.lobbyView().seats[0].connected).toBe(false);
    expect(adopted.lobbyView().seats[1].isHost).toBe(true);

    const token = pub.seatKeys['1'];
    adopted.connect('g1');
    adopted.message('g1', {
      t: 'hello',
      v: PROTOCOL_VERSION,
      roomId: 'ROOM01',
      name: 'B',
      token,
    });
    expect(sentOf(adoptedHarness, 'g1', 'welcome')?.seat).toBe(1);
    expect(latest(adoptedHarness.broadcasts, 'lobby')?.lobby.seats[1].connected).toBe(true);
  });
});

describe('RoomController timing, mapping and normalization', () => {
  it('does not extend the deadline when an action is rejected', () => {
    const harness = makeHarness();
    const started = startTwoHumans(harness, { turnSeconds: 20 });
    const deadline = started.snapshot.deadline;
    if (deadline === null) throw new Error('expected deadline');
    harness.room.message('a', {
      t: 'action',
      seq: started.seq,
      action: { t: 'end_buy' },
    });
    expect(errorsOf(harness, 'a')).toContain('illegal');
    harness.clock.advance(deadline - harness.clock.now());
    expect(latest(harness.broadcasts, 'update')?.seq ?? 0).toBeGreaterThan(started.seq);
  });

  it('restores the existing deadline on reconnect instead of starting a new turn', () => {
    const harness = makeHarness();
    const started = startTwoHumans(harness, { turnSeconds: 20 });
    const deadline = started.snapshot.deadline;
    if (deadline === null) throw new Error('expected deadline');
    harness.room.disconnect('a');
    harness.clock.advance(5_000);
    harness.room.connect('a2');
    harness.room.message('a2', {
      t: 'hello',
      v: PROTOCOL_VERSION,
      roomId: 'ROOM01',
      name: 'A',
      token: started.tokenA,
    });
    expect(sentOf(harness, 'a2', 'snapshot')?.deadline).toBe(deadline);
  });

  it('keeps a deadline while autoplay runs and restores it on reconnect', () => {
    const harness = makeHarness();
    const started = startTwoHumans(harness, { turnSeconds: 20 });
    const firstDeadline = started.snapshot.deadline;
    if (firstDeadline === null) throw new Error('expected deadline');
    harness.clock.advance(firstDeadline - harness.clock.now());
    const timedOut = latest(harness.broadcasts, 'update');
    expect(timedOut?.seq ?? 0).toBeGreaterThan(started.seq);
    const autoplayDeadline = harness.room.currentDeadline;
    expect(autoplayDeadline).not.toBeNull();

    harness.room.disconnect('a');
    harness.room.connect('a2');
    harness.room.message('a2', {
      t: 'hello',
      v: PROTOCOL_VERSION,
      roomId: 'ROOM01',
      name: 'A',
      token: started.tokenA,
    });
    const snapshot = sentOf(harness, 'a2', 'snapshot');
    expect(snapshot?.deadline).toBe(autoplayDeadline);
    if (autoplayDeadline === null) throw new Error('expected autoplay deadline');
    harness.clock.advance(autoplayDeadline - harness.clock.now());
    expect(latest(harness.broadcasts, 'update')?.seq ?? 0).toBeGreaterThan(timedOut?.seq ?? 0);
  });

  it('maps gapped lobby seats densely to player ids', () => {
    const harness = makeHarness();
    join(harness, 'a', 0, 'momotaro');
    join(harness, 'b', 2, 'alice');
    harness.room.message('a', { t: 'start' });
    expect(harness.room.seatToPlayer(0)).toBe(0);
    expect(harness.room.seatToPlayer(2)).toBe(1);
    expect(harness.room.seatToPlayer(1)).toBeNull();
    expect(harness.room.playerToSeat(0)).toBe(0);
    expect(harness.room.playerToSeat(1)).toBe(2);
    expect(harness.room.playerToSeat(2)).toBeNull();
  });
});

describe('RoomController frozen authority', () => {
  it('rejects actions while frozen and resumes after unfreeze', () => {
    const harness = makeHarness();
    const started = startTwoHumans(harness);
    harness.room.setFrozen(true);
    harness.room.message('a', { t: 'action', seq: started.seq, action: { t: 'roll' } });
    expect(errorsOf(harness, 'a')).toContain('bad_request');
    harness.room.setFrozen(false);
    const update = act(harness, 'a', started.seq, { t: 'roll' });
    expect(update.by).toBe(0);
  });

  it('cancels and blocks already-armed grace timers while frozen so CPU cannot act', () => {
    const harness = makeHarness();
    const started = startTwoHumans(harness, { years: 20, turnSeconds: 0 });
    // Advance until it is seat 1 (b)'s turn, then disconnect b to arm grace:1.
    let state = started.state;
    let seq = started.seq;
    for (let i = 0; i < 20 && actorOf(state) !== 1; i += 1) {
      const update = act(harness, 'a', seq, cpuDecide(GAME_DATA, state as GameState));
      state = update.state;
      seq = update.seq;
    }
    expect(actorOf(state)).toBe(1);
    harness.room.disconnect('b');
    // Freeze the host BEFORE grace:1 fires.
    harness.room.setFrozen(true);
    const seqAtFreeze = harness.room.currentSeq;
    // Advance well past graceMs (15s) but before replaceMs (120s): CPU must NOT act.
    harness.clock.advance(60_000);
    expect(harness.room.currentSeq).toBe(seqAtFreeze);
    expect(harness.room.lobbyView().seats[1].autoplay).toBe(false);
    expect(harness.room.lobbyView().seats[1].kind).toBe('human');
    // At 120s replacement still proceeds while frozen, without advancing game seq.
    harness.clock.advance(65_000);
    expect(harness.room.currentSeq).toBe(seqAtFreeze);
    expect(harness.room.lobbyView().seats[1].kind).toBe('cpu');
    // Once unfrozen, the replaced CPU takes its turn and advances seq.
    harness.room.setFrozen(false);
    harness.clock.advance(10_000);
    expect(harness.room.currentSeq).toBeGreaterThan(seqAtFreeze);
  });

  it('replaces an absent human with CPU while frozen, so a lone player can continue', () => {
    const harness = makeHarness();
    const started = startTwoHumans(harness, { years: 20, turnSeconds: 0 });
    harness.room.setFrozen(true);
    const seqAtFreeze = harness.room.currentSeq;
    harness.room.disconnect('b');
    // Replacement is not game progress: it must still happen while the room is frozen.
    harness.clock.advance(121_000);
    const lobby = latest(harness.broadcasts, 'lobby')?.lobby;
    expect(lobby?.seats[1].kind).toBe('cpu');
    expect(harness.room.currentSeq).toBe(seqAtFreeze);
    // With the other seat now CPU the remaining human is a majority of one and can play.
    harness.room.setFrozen(false);
    const update = act(harness, 'a', started.seq, { t: 'roll' });
    expect(update.by).toBe(0);
  });

  it('lets a 120s-replaced human reclaim the seat with its key (assets kept)', () => {
    const harness = makeHarness();
    const started = startTwoHumans(harness, { years: 20, turnSeconds: 0 });
    const cash = started.state.players[1]?.cash;
    harness.room.disconnect('b');
    harness.clock.advance(121_000);
    expect(harness.room.lobbyView().seats[1].kind).toBe('cpu');

    harness.room.connect('b2');
    harness.room.message('b2', {
      t: 'hello',
      v: PROTOCOL_VERSION,
      roomId: 'ROOM01',
      name: 'ぼリス',
      token: started.tokenB,
    });
    const welcome = sentOf(harness, 'b2', 'welcome');
    expect(welcome?.seat).toBe(1);
    expect(welcome?.lobby.seats[1].kind).toBe('human');
    expect(harness.room.publicState()?.players[1]?.cash).toBe(cash);
    expect(harness.room.lobbyView().seats[1].autoplay).toBe(false);
  });

  it('does not let a leaving human reclaim the CPU seat it gave up', () => {
    const harness = makeHarness();
    const started = startTwoHumans(harness, { years: 20, turnSeconds: 0 });
    harness.room.message('b', { t: 'leave' });
    harness.room.connect('b2');
    harness.room.message('b2', {
      t: 'hello',
      v: PROTOCOL_VERSION,
      roomId: 'ROOM01',
      name: 'ぼリス',
      token: started.tokenB,
    });
    expect(sentOf(harness, 'b2', 'welcome')?.seat).toBeNull();
  });
});

describe('RoomController migration authority and resync', () => {
  it('cannot reclaim a seat by display name when the adopted key is missing', () => {
    const harness = makeHarness();
    const started = startTwoHumans(harness);
    const pub = harness.room.publicSnapshot();
    delete pub.seatKeys['1'];
    const adoptedHarness = makeHarness();
    const adopted = RoomController.adopt({ ...pub, hostSeat: 0 }, adoptedHarness.deps);
    adopted.connect('g1');
    adopted.message('g1', {
      t: 'hello',
      v: PROTOCOL_VERSION,
      roomId: 'ROOM01',
      name: 'ぼリス',
      token: 'attacker-key',
    });
    expect(sentOf(adoptedHarness, 'g1', 'welcome')?.seat).toBeNull();
    expect(adopted.lobbyView().seats[1].kind).toBe('human');
    expect(adopted.lobbyView().seats[1].autoplay).toBe(true);
    void started;
  });

  it('carries pending report votes through adopt and flags on the second vote', () => {
    const harness = makeHarness();
    join(harness, 'a', 0, 'momotaro');
    const tokenB = join(harness, 'b', 1, 'alice');
    join(harness, 'c', 2, 'sinbad');
    harness.room.message('a', { t: 'report', seat: 2, reason: 'spam' });
    const pub = harness.room.publicSnapshot();
    expect(pub.reportVotes['2']?.length).toBe(1);

    const adoptedHarness = makeHarness();
    const adopted = RoomController.adopt(pub, adoptedHarness.deps);
    adopted.connect('b2');
    adopted.message('b2', {
      t: 'hello',
      v: PROTOCOL_VERSION,
      roomId: 'ROOM01',
      name: 'B',
      token: tokenB,
    });
    adopted.message('b2', { t: 'report', seat: 2, reason: 'abuse' });
    expect(adoptedHarness.broadcasts.some((msg) => msg.t === 'flag' && msg.seat === 2)).toBe(true);
    expect(harness.reports).toHaveLength(1);
  });

  it('flags explicit resync snapshots with the same seq', () => {
    const harness = makeHarness();
    const started = startTwoHumans(harness);
    harness.room.connect('a2');
    harness.room.message('a2', {
      t: 'hello',
      v: PROTOCOL_VERSION,
      roomId: 'ROOM01',
      name: 'A',
      token: started.tokenA,
    });
    harness.room.resync('a2');
    const snapshots = harness.sent
      .filter((entry) => entry.connId === 'a2' && entry.msg.t === 'snapshot')
      .map((entry) => entry.msg);
    const last = snapshots[snapshots.length - 1];
    expect(last?.t).toBe('snapshot');
    if (last?.t === 'snapshot') {
      expect(last.seq).toBe(started.seq);
      expect(last.resync).toBe(true);
    }
  });

  it('replays duplicate (seq, action) idempotently without double-apply or stale error', () => {
    const harness = makeHarness();
    const started = startTwoHumans(harness);
    const update1 = act(harness, 'a', started.seq, { t: 'roll' });
    expect(update1.seq).toBe(started.seq + 1);

    const errorsBefore = errorsOf(harness, 'a').length;
    const sentBefore = harness.sent.length;
    // Duplicate resend of the exact same (seq, action): must replay update1 directly and NOT double-apply.
    harness.room.message('a', { t: 'action', seq: started.seq, action: { t: 'roll' } });
    expect(harness.room.currentSeq).toBe(update1.seq);
    expect(errorsOf(harness, 'a').length).toBe(errorsBefore);
    const replayed = harness.sent.slice(sentBefore).find((e) => e.connId === 'a' && e.msg.t === 'update');
    expect(replayed?.msg.t === 'update' ? replayed.msg.seq : null).toBe(update1.seq);

    // Advance one more step, then resend the older action: host sends a resync snapshot instead of stale.
    const nextAction = cpuDecide(GAME_DATA, update1.state as GameState);
    const update2 = act(harness, 'a', update1.seq, nextAction);
    const sentBeforeResync = harness.sent.length;
    harness.room.message('a', { t: 'action', seq: started.seq, action: { t: 'roll' } });
    expect(harness.room.currentSeq).toBe(update2.seq);
    expect(errorsOf(harness, 'a').length).toBe(errorsBefore);
    const snap = harness.sent
      .slice(sentBeforeResync)
      .find((e) => e.connId === 'a' && e.msg.t === 'snapshot');
    expect(snap?.msg.t === 'snapshot' ? snap.msg.resync : false).toBe(true);
  });

  it('computes adopted deadline from relative turnElapsedMs (immune to clock skew) and re-arms turn/cpu/ack tasks on unfreeze & rearmTurn', () => {
    const harness = makeHarness();
    startTwoHumans(harness, { years: 1, turnSeconds: 20 });
    const pub = harness.room.publicSnapshot();
    expect(pub.deadline).not.toBeNull();
    expect(pub.turnElapsedMs).toBe(0);

    // New host's wall clock is skewed +60s ahead (old absolute deadline would already be expired):
    // adopting with relative turnElapsedMs must compute a fresh local deadline without firing immediately.
    const adoptedHarness = makeHarness();
    adoptedHarness.clock.advance(60_000);
    const adopted = RoomController.adopt({ ...pub, hostSeat: 1 }, adoptedHarness.deps, { frozen: true });
    expect(adopted.isFrozen).toBe(true);
    expect(adopted.currentDeadline).not.toBeNull();
    expect(adopted.currentDeadline as number).toBeGreaterThan(adoptedHarness.clock.now());
    expect(adopted.debugSnapshot().tasks.some((t) => t.kind === 'turn')).toBe(false);

    const deadlineBeforeUnfreeze = adopted.currentDeadline as number;
    adopted.setFrozen(false);
    adopted.rearmTurn();
    expect(adopted.currentDeadline).toBe(deadlineBeforeUnfreeze);
    expect(adopted.debugSnapshot().tasks.some((t) => t.kind === 'turn')).toBe(true);
  });

  it('restores elapsed turn time on adopt and fires immediately on unfreeze when already expired', () => {
    const harness = makeHarness({ fxScale: 0.01 });
    const started = startTwoHumans(harness, { years: 1, turnSeconds: 20 });
    harness.clock.advance(7_000);
    const pub = harness.room.publicSnapshot();
    expect(pub.turnElapsedMs).toBe(7_000);

    // Skewed +120s clock on successor: remaining time must be ~13s (20s - 7s + small fx), not 20s.
    const successor = makeHarness({ fxScale: 0.01 });
    successor.clock.advance(120_000);
    const adopted = RoomController.adopt({ ...pub, hostSeat: 1 }, successor.deps, { frozen: true });
    const remaining = (adopted.currentDeadline as number) - successor.clock.now();
    expect(remaining).toBeGreaterThan(12_000);
    expect(remaining).toBeLessThan(14_000);
    adopted.setFrozen(false);
    expect(adopted.currentSeq).toBe(started.seq);

    // Adopt a snapshot whose elapsed turn time already exceeds the 20s budget: stays paused while
    // frozen, then immediately runs timeout upon setFrozen(false).
    const overdueHarness = makeHarness({ fxScale: 0.01 });
    const overdue = RoomController.adopt(
      { ...pub, hostSeat: 1, turnElapsedMs: 25_000 },
      overdueHarness.deps,
      { frozen: true },
    );
    expect(overdue.currentSeq).toBe(started.seq);
    overdue.setFrozen(false);
    expect(overdue.currentSeq).toBeGreaterThan(started.seq);
    expect(
      overdueHarness.broadcasts.some((m) => m.t === 'system' && m.text.includes('時間切れ')),
    ).toBe(true);
  });

  it('never extends turn deadline across repeated freeze/unfreeze cycles or rearmTurn, and forceExpireTurnNow fires immediately', () => {
    const harness = makeHarness({ fxScale: 0.01 });
    const started = startTwoHumans(harness, { years: 1, turnSeconds: 20 });
    const initialDeadline = harness.room.currentDeadline as number;
    expect(initialDeadline).toBeGreaterThan(harness.clock.now());

    // Repeated freeze/unfreeze and rearmTurn must NEVER shift or recreate the deadline.
    for (let i = 0; i < 3; i += 1) {
      harness.clock.advance(2_000);
      harness.room.setFrozen(true);
      harness.clock.advance(2_000);
      harness.room.setFrozen(false);
      harness.room.rearmTurn();
      expect(harness.room.currentDeadline).toBe(initialDeadline);
    }
    expect(harness.room.currentSeq).toBe(started.seq);

    // Advancing to the exact original deadline fires timeout without extension.
    harness.clock.advance(initialDeadline - harness.clock.now());
    expect(harness.room.currentSeq).toBeGreaterThan(started.seq);

    // On a fresh timed turn, forceExpireTurnNow immediately expires the deadline and advances seq.
    const harness2 = makeHarness({ fxScale: 0.01 });
    const started2 = startTwoHumans(harness2, { years: 1, turnSeconds: 20 });
    expect(harness2.room.forceExpireTurnNow()).toBe(true);
    expect(harness2.room.currentSeq).toBeGreaterThan(started2.seq);
    expect(harness2.broadcasts.some((m) => m.t === 'system' && m.text.includes('時間切れ'))).toBe(true);
  });
});

describe('RoomController timer coalescing', () => {
  it('does not run a stale turn timer after the ack re-arms the phase', () => {
    const harness = makeHarness();
    const started = startTwoHumans(harness, { years: 3, turnSeconds: 20 });
    let state = started.state;
    let seq = started.seq;
    for (let i = 0; i < 5_000; i += 1) {
      if (state.phase.t === 'year_end') break;
      const actor = actorOf(state);
      if (actor === null) throw new Error('actor missing');
      const update = act(
        harness,
        actor === 0 ? 'a' : 'b',
        seq,
        cpuDecide(GAME_DATA, state as GameState),
      );
      state = update.state;
      seq = update.seq;
    }
    expect(state.phase.t).toBe('year_end');
    const before = seq;
    const deadline = harness.room.currentDeadline;
    if (deadline === null) throw new Error('expected turn deadline');
    // Jump past both the 6s ack and the old turn deadline in one tick.
    harness.clock.advance(deadline - harness.clock.now());
    const updates = harness.broadcasts.filter(
      (msg): msg is Extract<ServerMsg, { t: 'update' }> => msg.t === 'update' && msg.seq > before,
    );
    expect(updates.length).toBe(1);
    expect(updates[0].state.year).toBe(2);
    expect(updates[0].state.phase.t).not.toBe('year_end');
    const nextDeadline = harness.room.currentDeadline;
    if (nextDeadline !== null) expect(nextDeadline).toBeGreaterThan(harness.clock.now());
  });

  it('waits indefinitely for human confirmation at year_end when yearEndAckMs is 0 (local mode)', () => {
    const harness = makeHarness({ yearEndAckMs: 0 });
    const started = startTwoHumans(harness, { years: 1, turnSeconds: 0 });
    let state = started.state;
    let seq = started.seq;
    for (let i = 0; i < 5_000; i += 1) {
      if (state.phase.t === 'year_end') break;
      const actor = actorOf(state);
      if (actor === null) throw new Error('actor missing');
      const update = act(
        harness,
        actor === 0 ? 'a' : 'b',
        seq,
        cpuDecide(GAME_DATA, state as GameState),
      );
      state = update.state;
      seq = update.seq;
    }
    expect(state.phase.t).toBe('year_end');
    const before = seq;
    // Even after 2 minutes at fast speed, local year-end must not auto-ack.
    harness.clock.advance(120_000);
    const autoUpdates = harness.broadcasts.filter(
      (msg): msg is Extract<ServerMsg, { t: 'update' }> => msg.t === 'update' && msg.seq > before,
    );
    expect(autoUpdates).toHaveLength(0);
    expect(harness.room.publicState()?.phase.t).toBe('year_end');

    // Explicit human ack advances to game_over.
    const acked = act(harness, 'a', seq, { t: 'ack' });
    expect(acked.state.phase.t).toBe('game_over');
  });
});

describe('unlimited years and the end-game table action', () => {
  it('refuses a v1 client with a clear version-mismatch message', () => {
    const harness = makeHarness();
    harness.room.connect('old');
    harness.room.message('old', { t: 'hello', v: PROTOCOL_VERSION - 1, roomId: 'ROOM01', name: 'old' });
    const error = sentOf(harness, 'old', 'error');
    expect(error?.code).toBe('bad_version');
    expect(error?.message).toContain(`v${PROTOCOL_VERSION - 1}`);
    expect(error?.message).toContain(`v${PROTOCOL_VERSION}`);
    expect(sentOf(harness, 'old', 'welcome')).toBeUndefined();
  });

  it('refuses every later path for a v1 connection, even with a live seat token', () => {
    const harness = makeHarness();
    const started = startTwoHumans(harness, { years: 1, turnSeconds: 0 });
    const seqBefore = harness.room.currentSeq;
    const stateBefore = harness.room.publicState();

    harness.room.connect('old');
    harness.room.message('old', {
      t: 'hello',
      v: PROTOCOL_VERSION - 1,
      roomId: 'ROOM01',
      name: 'old',
      token: started.tokenB,
    });
    expect(errorsOf(harness, 'old')).toContain('bad_version');
    expect(sentOf(harness, 'old', 'welcome')).toBeUndefined();

    // Every non-hello message is refused on the same connection: seat claim, action, chat,
    // progress, host commands and even ping. None of them may touch the room.
    const paths: ClientMsg[] = [
      { t: 'take_seat', index: 1 },
      { t: 'action', seq: seqBefore, action: { t: 'roll' } },
      { t: 'chat', text: 'v1' },
      { t: 'progress', seq: seqBefore },
      { t: 'settings', settings: { years: 5 } },
      { t: 'start' },
      { t: 'ping', at: 1 },
      { t: 'leave' },
    ];
    const badBefore = errorsOf(harness, 'old').filter((code) => code === 'bad_version').length;
    for (const message of paths) harness.room.message('old', message);
    const badAfter = errorsOf(harness, 'old').filter((code) => code === 'bad_version').length;
    expect(badAfter - badBefore).toBe(paths.length);
    expect(sentOf(harness, 'old', 'welcome')).toBeUndefined();
    expect(sentOf(harness, 'old', 'snapshot')).toBeUndefined();
    expect(harness.room.currentSeq).toBe(seqBefore);
    expect(harness.room.publicState()).toEqual(stateBefore);
    expect(harness.room.lobbyView().seats[1].connected).toBe(true); // untouched seat 1 of 'b'

    // The gate is version-based, not a permanent ban: a fresh v2 hello on the same connection
    // re-authenticates the stored seat.
    harness.room.message('old', {
      t: 'hello',
      v: PROTOCOL_VERSION,
      roomId: 'ROOM01',
      name: 'old-now-current',
      token: started.tokenB,
    });
    expect(sentOf(harness, 'old', 'welcome')?.seat).toBe(1);
    expect(sentOf(harness, 'old', 'snapshot')?.seq).toBe(seqBefore);
  });

  it('requires a fresh v2 hello even when a restored room still stores an old guest key', () => {
    const harnessA = makeHarness();
    const started = startTwoHumans(harnessA, { years: 1, turnSeconds: 0 });
    const json = harnessA.room.serialize();

    const harnessB = makeHarness();
    harnessB.room = RoomController.restore(json, harnessB.deps, { connections: false });
    expect(harnessB.room.lobbyView().seats[1].connected).toBe(false);

    // The v1 owner still knows the seat token, but that is not a way back in.
    harnessB.room.connect('old');
    harnessB.room.message('old', {
      t: 'hello',
      v: PROTOCOL_VERSION - 1,
      roomId: 'ROOM01',
      name: 'b-old',
      token: started.tokenB,
    });
    expect(errorsOf(harnessB, 'old')).toContain('bad_version');
    expect(sentOf(harnessB, 'old', 'welcome')).toBeUndefined();
    expect(sentOf(harnessB, 'old', 'snapshot')).toBeUndefined();
    const badBefore = errorsOf(harnessB, 'old').filter((code) => code === 'bad_version').length;
    harnessB.room.message('old', { t: 'take_seat', index: 1 });
    expect(errorsOf(harnessB, 'old').filter((code) => code === 'bad_version').length).toBe(badBefore + 1);
    expect(harnessB.room.lobbyView().seats[1].connected).toBe(false);

    // A current build proves the same key with a fresh v2 hello and gets the seat back.
    harnessB.room.message('old', {
      t: 'hello',
      v: PROTOCOL_VERSION,
      roomId: 'ROOM01',
      name: 'b-now-current',
      token: started.tokenB,
    });
    expect(sentOf(harnessB, 'old', 'welcome')?.seat).toBe(1);
    expect(sentOf(harnessB, 'old', 'snapshot')?.seq).toBe(started.seq);
    expect(harnessB.room.lobbyView().seats[1].connected).toBe(true);
  });

  it('treats connections saved by an old build as unversioned until they re-hello', () => {
    const harnessA = makeHarness();
    const started = startTwoHumans(harnessA, { years: 1, turnSeconds: 0 });
    // An old save recorded helloSent but had no per-connection wire version.
    const legacy = JSON.parse(harnessA.room.serialize()) as {
      connections: { protocolVersion?: number; helloSent?: boolean }[];
    };
    for (const conn of legacy.connections) {
      delete conn.protocolVersion;
      conn.helloSent = true;
    }

    const harnessB = makeHarness();
    harnessB.room = RoomController.restore(JSON.stringify(legacy), harnessB.deps, { connections: true });
    const badBefore = errorsOf(harnessB, 'b').filter((code) => code === 'bad_version').length;
    harnessB.room.message('b', { t: 'take_seat', index: 1 });
    expect(errorsOf(harnessB, 'b').filter((code) => code === 'bad_version').length).toBe(badBefore + 1);

    harnessB.room.message('b', {
      t: 'hello',
      v: PROTOCOL_VERSION,
      roomId: 'ROOM01',
      name: 'ぼリス',
      token: started.tokenB,
    });
    expect(sentOf(harnessB, 'b', 'welcome')?.seat).toBe(1);
  });

  it('rejects an unknown end_game mode without changing state or seq', () => {
    const harness = makeHarness();
    const started = startTwoHumans(harness, { years: 0, turnSeconds: 0 });
    const before = harness.room.publicState();
    harness.room.message('a', {
      t: 'action',
      seq: started.seq,
      action: { t: 'end_game', mode: 'bogus' } as unknown as Action,
    });
    expect(errorsOf(harness, 'a')).toContain('illegal');
    expect(harness.room.currentSeq).toBe(started.seq);
    expect(harness.room.publicState()).toEqual(before);
    expect(harness.room.publicState()?.phase.t).not.toBe('game_over');
    expect(harness.room.publicState()?.finalYear ?? null).toBeNull();
  });

  it('accepts years=0 in the lobby and lets only the host declare the final year out of turn', () => {
    const harness = makeHarness();
    const started = startTwoHumans(harness, { years: 0, turnSeconds: 0 });
    expect(started.state.config.years).toBe(0);
    expect(errorsOf(harness, 'a')).not.toContain('bad_request');

    // Move the turn away from the host seat (seat 0 -> player 0) without ending the game.
    let state = started.state;
    let seq = started.seq;
    for (let i = 0; i < 400 && actorOf(state) === 0; i += 1) {
      const update = act(harness, 'a', seq, cpuDecide(GAME_DATA, state as GameState));
      state = update.state;
      seq = update.seq;
    }
    expect(actorOf(state)).toBe(1);

    // A guest can never end the room.
    harness.room.message('b', { t: 'action', seq, action: { t: 'end_game', mode: 'final_year' } });
    expect(errorsOf(harness, 'b')).toContain('not_host');

    // The host may, even though it is not the host's turn.
    const ended = act(harness, 'a', seq, { t: 'end_game', mode: 'final_year' });
    expect(ended.state.finalYear).toBe(ended.state.year);
    expect(ended.fx.some((fx) => fx.t === 'final_year')).toBe(true);
    expect(harness.room.publicState()?.finalYear).toBe(ended.state.year);
  });

  it('lets any human end a local-policy game immediately', () => {
    const harness = makeHarness({ endGamePolicy: 'any-human' });
    const started = startTwoHumans(harness, { years: 0, turnSeconds: 0 });
    const update = act(harness, 'b', started.seq, { t: 'end_game', mode: 'now' });
    expect(update.state.phase.t).toBe('game_over');
    expect(update.fx.some((fx) => fx.t === 'game_over')).toBe(true);
  });
});

describe('fxDuration', () => {
  it('uses the standard presentation times', () => {
    const dice: Fx = { t: 'dice', values: [1, 2] };
    const say: Fx = { t: 'say', speaker: 'narrator', text: 'あいう' };
    expect(fxDuration(dice)).toBe(FX_MS.dice);
    expect(fxDuration(say)).toBe(FX_MS.sayBase + 3 * FX_MS.sayPerChar);
    expect(fxDuration({ t: 'game_over', ranking: [0] })).toBe(FX_MS.game_over);
  });
});