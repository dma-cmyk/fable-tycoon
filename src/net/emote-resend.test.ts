import { describe, expect, it } from 'vitest';
import { GAME_DATA } from '../data/index';
import type { ClientMsg, EmoteEvent, ServerMsg } from './protocol';
import { COMM, EMOTE_RATE_LIMITED_MESSAGE, PROTOCOL_VERSION } from './protocol';
import { RoomController } from './room';
import type { RoomDeps } from './room';
import {
  EMOTE_CONTENT_DEDUPE_MS,
  EMOTE_REJECTION_WINDOW_MS,
  EMOTE_RESEND_MS,
  EMOTE_RESEND_TTL_MS,
  EMOTE_STALE_MS,
  EmoteInbox,
  emoteExpired,
  EmoteResender,
  isRepeatCooldownNotice,
} from './emote-resend';

// ---------------------------------------------------------------- deterministic harness

/** Only `now`/`advance` are exercised here; room timers just need somewhere to land. */
function fakeClock(start = 1_000_000) {
  let nowMs = start;
  return {
    now: () => nowMs,
    advance: (ms: number) => {
      nowMs += ms;
    },
  };
}

type EmoteMsg = Extract<ClientMsg, { t: 'emote' }>;

function makeRoom(clock: { now: () => number }) {
  const broadcasts: ServerMsg[] = [];
  const deps: RoomDeps = {
    roomId: 'ROOM01',
    now: clock.now,
    setTimer: () => 0,
    clearTimer: () => undefined,
    randomInt: (n) => (n <= 0 ? 0 : 1 % n),
    data: GAME_DATA,
    send: () => undefined,
    broadcast: (msg) => broadcasts.push(msg),
    report: () => undefined,
    reportAccepted: () => undefined,
  };
  const room = new RoomController(deps);
  const join = (conn: string, seat: number, characterId: string, name: string) => {
    room.connect(conn);
    room.message(conn, { t: 'hello', v: PROTOCOL_VERSION, roomId: 'ROOM01', name });
    room.message(conn, { t: 'take_seat', index: seat });
    room.message(conn, { t: 'pick_character', characterId });
  };
  join('a', 0, 'momotaro', 'あリス');
  join('b', 1, 'alice', 'ぼリス');
  const emotes = () =>
    broadcasts.filter((msg): msg is Extract<ServerMsg, { t: 'emote' }> => msg.t === 'emote');
  return { room, emotes };
}

describe('emote resend', () => {
  it('delivers a poke whose first request was lost, exactly once per receiver', () => {
    const clock = fakeClock();
    const { room, emotes } = makeRoom(clock);
    const resender = new EmoteResender();
    const msg: EmoteMsg = { t: 'emote', emoteId: 'throw_tomato', target: 1 };

    // The public relay drops the first ClientMsg (a real loss; no host-side broadcast at all).
    let attempts = 0;
    const network = (out: EmoteMsg): void => {
      attempts += 1;
      if (attempts === 1) return;
      room.message('a', out);
    };

    resender.enqueue(msg, 'guest', clock.now());
    network(msg);
    expect(attempts).toBe(1);
    expect(emotes()).toHaveLength(0);

    // First retry: the room accepts it and broadcasts the poke.
    clock.advance(EMOTE_RESEND_MS);
    const first = resender.due(clock.now(), 'guest');
    expect(first).toEqual([msg]);
    for (const out of first) network(out);
    expect(emotes()).toHaveLength(1);
    const delivered = emotes()[0].emote;

    // Second retry: identical request → the room re-broadcasts the SAME event id, no new cooldown.
    clock.advance(EMOTE_RESEND_MS);
    const second = resender.due(clock.now(), 'guest');
    expect(second).toEqual([msg]);
    for (const out of second) network(out);
    expect(emotes().map((entry) => entry.emote.id)).toEqual([delivered.id, delivered.id]);

    // Receivers show it once; the repeated copy is dropped by the existing event id.
    const inbox = new EmoteInbox();
    expect(inbox.accept(emotes()[0].emote, clock.now())).toBe(true);
    expect(inbox.accept(emotes()[1].emote, clock.now())).toBe(false);

    // The retries did not spend the emote cooldown: a deliberate repeat is still rate-limited.
    clock.advance(COMM.emoteResendWindowMs);
    room.message('a', msg);
    expect(emotes()).toHaveLength(2);
  });

  it('stops copying after the bounded window and never retries under another role', () => {
    const clock = fakeClock();
    const resender = new EmoteResender();
    const msg: EmoteMsg = { t: 'emote', emoteId: 'jack_sprout', target: 1 };

    resender.enqueue(msg, 'guest', clock.now());
    expect(resender.due(clock.now() + EMOTE_RESEND_MS, 'host')).toEqual([]);
    expect(resender.due(clock.now() + EMOTE_RESEND_TTL_MS, 'guest')).toEqual([]);
    expect(resender.size).toBe(0);

    // Exactly two extra copies are ever produced for one press.
    resender.enqueue(msg, 'host', clock.now());
    let copies = 0;
    for (let elapsed = 0; elapsed <= EMOTE_RESEND_TTL_MS * 2; elapsed += EMOTE_RESEND_MS) {
      copies += resender.due(clock.now() + elapsed, 'host').length;
    }
    expect(copies).toBe(2);
  });

  it('silences only the rate-limit notices that answer its own retries', () => {
    const clock = fakeClock();
    const resender = new EmoteResender();
    const msg: EmoteMsg = { t: 'emote', emoteId: 'throw_pie', target: 1 };
    const notice = {
      t: 'error' as const,
      code: 'rate_limited' as const,
      message: EMOTE_RATE_LIMITED_MESSAGE,
    };

    resender.enqueue(msg, 'guest', clock.now());
    // The first request's notice arrives before any repeat went out: the user still sees it.
    expect(isRepeatCooldownNotice(notice, resender, clock.now() + 100)).toBe(false);

    // Each repeat sent (old authority) can silence exactly one cooldown notice.
    clock.advance(EMOTE_RESEND_MS);
    expect(resender.due(clock.now(), 'guest')).toEqual([msg]);
    expect(isRepeatCooldownNotice(notice, resender, clock.now() + 100)).toBe(true);
    clock.advance(EMOTE_RESEND_MS);
    expect(resender.due(clock.now(), 'guest')).toEqual([msg]);
    expect(isRepeatCooldownNotice(notice, resender, clock.now() + 100)).toBe(true);
    expect(isRepeatCooldownNotice(notice, resender, clock.now() + 200)).toBe(false);

    // Chat and other rate limits are never silenced, even with a repeat outstanding.
    const chatResender = new EmoteResender();
    chatResender.enqueue(msg, 'guest', clock.now());
    clock.advance(EMOTE_RESEND_MS);
    expect(chatResender.due(clock.now(), 'guest')).toEqual([msg]);
    expect(
      isRepeatCooldownNotice(
        { ...notice, message: 'チャットが速すぎます。少し待ってください' },
        chatResender,
        clock.now() + 100,
      ),
    ).toBe(false);
    // The outstanding repeat still silences its own notice...
    expect(isRepeatCooldownNotice(notice, chatResender, clock.now() + 200)).toBe(true);

    // ...but a notice arriving after the window is a genuinely new rejection and must be shown.
    const lateResender = new EmoteResender();
    lateResender.enqueue(msg, 'guest', clock.now());
    clock.advance(EMOTE_RESEND_MS);
    expect(lateResender.due(clock.now(), 'guest')).toEqual([msg]);
    expect(isRepeatCooldownNotice(notice, lateResender, clock.now() + EMOTE_REJECTION_WINDOW_MS + 1)).toBe(false);
  });

  it('keeps the resend window shorter than the smallest emote cooldown', () => {
    const shortest = Math.min(...GAME_DATA.emotes.map((emote) => emote.cooldownMs));
    expect(EMOTE_RESEND_TTL_MS).toBeLessThan(COMM.emoteResendWindowMs);
    expect(COMM.emoteResendWindowMs).toBeLessThan(shortest);
  });

  it('drops a stale poke instead of popping it up late', () => {
    const clock = fakeClock();
    const inbox = new EmoteInbox();
    const event: EmoteEvent = { id: 7, seat: 0, emoteId: 'throw_pie', target: 1, at: clock.now() };

    expect(inbox.accept(event, clock.now())).toBe(true);
    expect(new EmoteInbox().accept({ ...event, at: clock.now() - EMOTE_STALE_MS - 1 }, clock.now())).toBe(
      false,
    );
    // The send queue uses the same bound, so a poke queued through a long reconnect is dropped.
    expect(emoteExpired(clock.now(), clock.now() + EMOTE_STALE_MS)).toBe(false);
    expect(emoteExpired(clock.now(), clock.now() + EMOTE_STALE_MS + 1)).toBe(true);
    // Unknown host clock (no heartbeat yet) skips only the age gate, not the duplicate gate.
    expect(inbox.accept(event, null)).toBe(false);
    expect(new EmoteInbox().accept(event, null)).toBe(true);

    // A retry handled by a new host can mint a new id for the same poke; the content window still
    // shows it once. A deliberate repeat after the shortest cooldown is shown again.
    const afterHandover = new EmoteInbox();
    expect(afterHandover.accept(event, clock.now())).toBe(true);
    expect(afterHandover.accept({ ...event, id: 9, at: event.at + 1_000 }, clock.now())).toBe(false);
    expect(
      afterHandover.accept({ ...event, id: 10, at: event.at + EMOTE_CONTENT_DEDUPE_MS }, clock.now()),
    ).toBe(true);

    // A genuinely new poke is still shown.
    expect(inbox.accept({ ...event, id: 8, emoteId: 'throw_tomato' }, clock.now())).toBe(true);
  });
});