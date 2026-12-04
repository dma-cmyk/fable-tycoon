// Cosmetic emotes / pokes ride the same lossy public-broker relay as everything else, but unlike
// chat there is no history replay: one dropped packet means the bubble never appears. Repeat the
// request a bounded number of times (the room turns an identical repeat into a re-broadcast of the
// SAME event id), and show each event id at most once.
//
// No wire shape changes: the request is the existing `{ t: 'emote', emoteId, target }`, and the
// duplicate mark is the existing `EmoteEvent.id` (+ seat/at, which survive an authority change).

import type { ClientMsg, EmoteEvent, ServerMsg } from './protocol';
import { EMOTE_RATE_LIMITED_MESSAGE } from './protocol';

type EmoteMsg = Extract<ClientMsg, { t: 'emote' }>;

/** Same cadence as the lobby request safety net in online-session (take_seat / pick_character). */
export const EMOTE_RESEND_MS = 800;
/** Extra copies after the first send. */
export const EMOTE_RESEND_COPIES = 2;
/**
 * Hard stop for copies of one emote. Kept below the room's resend window and below the shortest
 * per-emote cooldown (3000 ms), so a retried poke can never turn into a second bubble.
 */
export const EMOTE_RESEND_TTL_MS = 2_400;

/** An event older than this on the HOST's clock is shown by nobody (e.g. a relayed backlog). */
export const EMOTE_STALE_MS = 8_000;

/**
 * How long a sent repeat may still be answered by a `rate_limited` notice. Old-build authorities
 * reject each repeat; the reply is silenced while it belongs to one of our own copies.
 */
export const EMOTE_REJECTION_WINDOW_MS = 3_000;

/**
 * Same (seat, emoteId, target) inside this window is the same poke even if it arrives with a new
 * id (e.g. a retry handled by a host that took over mid-flight). Must stay below the shortest
 * per-emote cooldown (3000 ms), so a deliberate repeat is never swallowed.
 */
export const EMOTE_CONTENT_DEDUPE_MS = 2_400;

/** An event this old is not shown/forwarded (send queue and receivers share the rule). */
export function emoteExpired(sentAt: number, now: number): boolean {
  return now - sentAt > EMOTE_STALE_MS;
}

/**
 * True when a server error is the emote cooldown notice for one of our own automatic repeat copies
 * (only an authority that predates the idempotent re-broadcast rejects them). The first copy's
 * notice arrives before any repeat was sent and is therefore not suppressed.
 */
export function isRepeatCooldownNotice(
  error: Extract<ServerMsg, { t: 'error' }>,
  resender: EmoteResender,
  now: number,
): boolean {
  if (error.code !== 'rate_limited' || error.message !== EMOTE_RATE_LIMITED_MESSAGE) return false;
  return resender.consumeRejection(now);
}

/** Bounded memory for shown event ids; the emote rate limit makes this many unreachable in 8 s. */
const SEEN_LIMIT = 64;

interface Pending {
  msg: EmoteMsg;
  role: 'host' | 'guest';
  copiesLeft: number;
  nextAt: number;
  expiresAt: number;
}

/**
 * Deterministic (caller-supplied `now`) retry queue for one session. The owner drives `due()` from
 * its watchdog and sends whatever comes back through the normal path.
 */
export class EmoteResender {
  private pending: Pending[] = [];
  /** Send times of repeat copies, each of which may be answered with a `rate_limited` notice. */
  private readonly retrySentAt: number[] = [];

  enqueue(msg: EmoteMsg, role: 'host' | 'guest', now: number): void {
    // Copy the payload: a later UI mutation must not alter a queued resend.
    const copy: EmoteMsg = {
      t: 'emote',
      emoteId: msg.emoteId,
      ...(msg.target !== undefined ? { target: msg.target } : {}),
    };
    this.pending.push({
      msg: copy,
      role,
      copiesLeft: EMOTE_RESEND_COPIES,
      nextAt: now + EMOTE_RESEND_MS,
      expiresAt: now + EMOTE_RESEND_TTL_MS,
    });
  }

  /**
   * Messages whose next attempt is due. Expired entries and entries sent under another role (an
   * authority change re-seats the same client) are dropped without sending.
   */
  due(now: number, role: 'host' | 'guest'): EmoteMsg[] {
    this.pruneRejections(now);
    const out: EmoteMsg[] = [];
    const keep: Pending[] = [];
    for (const entry of this.pending) {
      if (entry.role !== role) continue;
      if (now >= entry.expiresAt) continue;
      if (now < entry.nextAt) {
        keep.push(entry);
        continue;
      }
      out.push(entry.msg);
      this.retrySentAt.push(now);
      entry.copiesLeft -= 1;
      entry.nextAt += EMOTE_RESEND_MS;
      if (entry.copiesLeft > 0) keep.push(entry);
    }
    this.pending = keep;
    return out;
  }

  /**
   * True when a `rate_limited` notice should stay silent: it answers one of our own repeat copies
   * (only an authority that predates the idempotent re-broadcast rejects them). The first copy's
   * notice, and any notice sent before a repeat, still reaches the UI. Each repeat can silence one
   * notice; entries expire so a genuinely new rejection is shown again.
   */
  consumeRejection(now: number): boolean {
    this.pruneRejections(now);
    if (this.retrySentAt.length === 0) return false;
    this.retrySentAt.shift();
    return true;
  }

  private pruneRejections(now: number): void {
    const cutoff = now - EMOTE_REJECTION_WINDOW_MS;
    while (this.retrySentAt.length > 0 && this.retrySentAt[0] <= cutoff) this.retrySentAt.shift();
    if (this.retrySentAt.length > 16) this.retrySentAt.splice(0, this.retrySentAt.length - 16);
  }

  clear(): void {
    this.pending = [];
    this.retrySentAt.length = 0;
  }

  get size(): number {
    return this.pending.length;
  }
}

/**
 * Receive-side gate. `accept` is false for (a) a re-broadcast of an event id already shown (the
 * room repeats the same event so a lost first copy can be recovered), (b) the same poke arriving
 * again under a new id within this window (a retry handled by a host that just took over), and
 * (c) an event that is already stale on the host's clock (a late relayed copy must not pop up).
 * Content comparisons use the host-stamped `at`, so network jitter cannot swallow a deliberate
 * repeat (the authority enforces a >=3000 ms gap for the same emote).
 */
export class EmoteInbox {
  private readonly seen = new Set<string>();
  private readonly order: string[] = [];
  /** Content key -> host time of the last shown copy. */
  private readonly recent = new Map<string, number>();

  accept(emote: EmoteEvent, hostNow: number | null): boolean {
    if (hostNow !== null && emoteExpired(emote.at, hostNow)) return false;
    // seat + id are room-unique; `at` keeps the key stable across a host change that might reuse ids.
    const key = `${emote.seat}:${emote.id}:${emote.at}`;
    if (this.seen.has(key)) return false;
    const contentKey = `${emote.seat}:${emote.emoteId}:${emote.target ?? '-'}`;
    const shownAt = this.recent.get(contentKey);
    if (shownAt !== undefined && emote.at > shownAt && emote.at - shownAt < EMOTE_CONTENT_DEDUPE_MS) {
      return false;
    }
    this.seen.add(key);
    this.order.push(key);
    this.recent.set(contentKey, shownAt === undefined ? emote.at : Math.max(shownAt, emote.at));
    if (this.order.length > SEEN_LIMIT) {
      const oldest = this.order.shift();
      if (oldest !== undefined) this.seen.delete(oldest);
    }
    if (this.recent.size > SEEN_LIMIT) {
      const oldest = this.recent.keys().next();
      if (!oldest.done) this.recent.delete(oldest.value);
    }
    return true;
  }
}
