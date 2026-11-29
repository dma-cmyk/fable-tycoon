/**
 * Slice D — the leader seats:
 *   F06 首位交代バナー (a gold band under the top chrome when the total-assets leader changes)
 *   F23 順位行の移動トレイル (a 0.42 s after-image inside the row that just moved)
 *
 * Neither writes state: F06 is derived from `netWorth` of the public state (all clients agree),
 * and F23 is a class `GameScreen.renderRanking` puts on a row it already rebuilt. Both attach to
 * the top bar through stable hooks only — `data-seat`, `.rank-row`, `.game-topbar`,
 * `.ranking-panel` — and draw in their own overlay layers, so the top bar's DOM and the paper
 * theme stay untouched.
 */

import { assetUrl, charsById, characterSprite } from '../format';
import { registerFxCue, type FxCueContext } from './fxDirector';
import { overlapsRect, rectOf, safeViewportRect } from './fxAnchor';
import type { FxCue, FxIntensity, FxRect } from './fxTypes';
import '../../styles/fx-ceremony.css';

type LeaderCue = Extract<FxCue, { kind: 'leaderChange' }>;

/** The plan's cooldown: a lead that flips twice in a breath must not stack two banners. */
export const LEADER_BANNER_COOLDOWN_MS = 8000;

/** Who has the most assets. Ties go to the lower seat id, exactly like `renderRanking`. */
export function leaderOf(seats: readonly { id: number; worth: number }[]): number | null {
  let best: { id: number; worth: number } | null = null;
  for (const seat of seats) {
    if (!Number.isFinite(seat.worth)) continue;
    if (!best || seat.worth > best.worth || (seat.worth === best.worth && seat.id < best.id)) best = seat;
  }
  return best?.id ?? null;
}

export interface LeaderWatch {
  leader: number | null;
  /** `performance.now()` of the last banner that actually drew. */
  shownAt: number;
}

export interface LeaderWatchInput {
  entry: LeaderWatch | null;
  seats: readonly { id: number; worth: number }[];
  nowMs: number;
  /** Snapshot / event stage / year-end dialog / result screen / modal / game over. */
  suppressed?: boolean;
  cooldownMs?: number;
}

/**
 * Pure leader-change detection. Returns the next watch state plus the banner to play, if any.
 * The previous leader is stored even when the banner is suppressed (the plan's rule): a change
 * that happened behind a purchase sheet must not pop up minutes later.
 */
export function trackLeader(input: LeaderWatchInput): { next: LeaderWatch; change: { fromId: number; toId: number } | null } {
  const nextLeader = leaderOf(input.seats);
  const previous = input.entry;
  // A fresh session has shown nothing yet: `-Infinity` keeps the first flip out of the cooldown
  // (a real timestamp would block it, since `performance.now()` starts near zero on load).
  const next: LeaderWatch = { leader: nextLeader, shownAt: previous?.shownAt ?? Number.NEGATIVE_INFINITY };
  if (input.suppressed) return { next, change: null };
  if (!previous || previous.leader === null || nextLeader === null) return { next, change: null };
  if (previous.leader === nextLeader) return { next, change: null };
  const cooldown = input.cooldownMs ?? LEADER_BANNER_COOLDOWN_MS;
  if (input.nowMs - previous.shownAt < cooldown) return { next, change: null };
  return { next, change: { fromId: previous.leader, toId: nextLeader } };
}

/**
 * Band geometry: centred under the top chrome (the chips), above the board. `moveOutOf`-style
 * push-down if the subtitle lane sits at the top (the purchase sheet), and `null` when it would
 * still touch the subtitle — F06 must never cover a spoken line.
 */
export function leaderBandRect(
  bounds: FxRect,
  chromeBottom: number | null,
  message: FxRect | null,
  width: number,
  height: number,
): FxRect | null {
  const w = Math.round(Math.min(width, Math.max(120, bounds.width - 16)));
  const left = Math.round(bounds.left + (bounds.width - w) / 2);
  let top = Math.round((chromeBottom ?? bounds.top) + 8);
  const make = (): FxRect => ({ left, top, right: left + w, bottom: top + Math.round(height), width: w, height: Math.round(height) });
  if (message && overlapsRect(make(), message, 4)) top = Math.round(message.bottom + 8);
  const rect = make();
  if (rect.bottom > bounds.bottom - 8) return null;
  if (message && overlapsRect(rect, message, 4)) return null;
  return rect;
}

/** The band must clear both the top bar and (on phones) the ranking strip that sits under it. */
export function leaderChromeBottom(topbar: FxRect | null, ranking: FxRect | null): number | null {
  if (!topbar) return ranking?.bottom ?? null;
  if (!ranking) return topbar.bottom;
  return Math.max(topbar.bottom, ranking.top >= topbar.bottom - 2 ? ranking.bottom : topbar.bottom);
}

/** F23: the class a moved row carries for 0.42 s (控えめ / reduced motion keep the ▲▼ only). */
export function trailClass(direction: 'up' | 'down' | null, intensity: FxIntensity): string {
  if (!direction || intensity === 'calm') return '';
  return direction === 'up' ? 'is-moved-up' : 'is-moved-down';
}

// ---------------------------------------------------------------- seat cast

/** Display data the screen owns: F06 needs two names and two faces for seats it names. */
export interface FxSeatCast {
  name: string;
  characterId: string | null;
}

export type FxSeatLookup = (playerId: number) => FxSeatCast | null;

let seatLookup: FxSeatLookup | null = null;

export function provideFxSeatLookup(lookup: FxSeatLookup | null): void {
  seatLookup = lookup;
}

/** Shared with `fxCeremony` (F11 names its winner the same way). */
export function fxSeat(playerId: number): FxSeatCast | null {
  if (!seatLookup) return null;
  try {
    return seatLookup(playerId);
  } catch {
    return null;
  }
}

function faceOf(characterId: string | null | undefined): string | null {
  if (!characterId) return null;
  return characterSprite(charsById.get(characterId)) || assetUrl(`assets/chars/${characterId}.webp`);
}

function span(className: string, text: string): HTMLSpanElement {
  const el = document.createElement('span');
  el.className = className;
  el.textContent = text;
  return el;
}

function face(characterId: string | null | undefined, className: string): HTMLElement {
  const src = faceOf(characterId);
  if (!src) {
    const placeholder = document.createElement('span');
    placeholder.className = `${className} is-empty`;
    placeholder.textContent = '👤';
    return placeholder;
  }
  const img = document.createElement('img');
  img.className = className;
  img.src = src;
  img.alt = '';
  img.draggable = false;
  return img;
}

/**
 * F06: a gold band 1.8 s under the chips («首位交代！» / «あなたが首位！») with the two faces and
 * names, a gold starburst behind it in 派手, and a 0.4 s ring over the new leader's row. No new
 * wait: the cue is played from `applyState`, which no fx budget covers.
 */
export function playLeaderChange(cue: LeaderCue, ctx: FxCueContext): boolean | void {
  const calm = ctx.profile.intensity === 'calm';
  const flashy = ctx.profile.intensity === 'flashy';
  const rate = Math.max(1, ctx.speed);

  const topbar = rectOf(document.querySelector('.game-topbar'));
  const ranking = rectOf(document.querySelector('.ranking-panel'));
  const chromeBottom = leaderChromeBottom(topbar, ranking);
  const bounds = safeViewportRect(8);
  const width = Math.min(420, Math.round(bounds.width - 16));
  const height = bounds.width > 700 ? 74 : 66;
  const rect = leaderBandRect(bounds, chromeBottom, ctx.anchors.messageRect(), width, height);
  if (!rect) return false;

  const from = fxSeat(cue.fromId);
  const to = fxSeat(cue.toId);
  if (!to && !from) return false;

  const band = document.createElement('div');
  band.className = `fx-leader-band${calm ? ' is-instant' : ''}${flashy ? ' is-flashy' : ''}`;
  band.style.left = `${rect.left}px`;
  band.style.top = `${rect.top}px`;
  band.style.width = `${rect.width}px`;
  band.style.height = `${rect.height}px`;

  if (flashy) {
    const rays = document.createElement('div');
    rays.className = 'fx-leader-rays';
    band.append(rays);
  }

  const title = span('fx-leader-title', cue.isLocal ? 'あなたが首位！' : '首位交代！');
  const cast = document.createElement('div');
  cast.className = 'fx-leader-cast';
  if (from) {
    cast.append(
      face(from.characterId, 'fx-leader-face'),
      span('fx-leader-name', from.name),
    );
    cast.append(span('fx-leader-arrow', '→'));
  }
  if (to) {
    const toFace = face(to.characterId, 'fx-leader-face is-new');
    cast.append(toFace, span('fx-leader-name is-new', to.name));
  }
  band.append(cast, title);
  ctx.el.append(band);

  if (!calm) {
    // The new leader's row glows for 0.42 s. The rows are re-rendered on the next coalesced
    // HUD frame, so wait one frame before measuring; a missing row just skips the ring.
    ctx.after(60, () => {
      const row = document.querySelector<HTMLElement>(`.rank-row[data-seat="${cue.toId}"]`);
      const rowRect = rectOf(row);
      if (!rowRect) return;
      const ring = document.createElement('div');
      ring.className = 'fx-leader-row-ring';
      ring.style.left = `${Math.round(rowRect.left - 3)}px`;
      ring.style.top = `${Math.round(rowRect.top - 3)}px`;
      ring.style.width = `${Math.round(rowRect.width + 6)}px`;
      ring.style.height = `${Math.round(rowRect.height + 6)}px`;
      ctx.el.append(ring);
      ctx.after(flashy ? 420 : 300, () => ring.remove());
    });
  }

  if (flashy) {
    ctx.burst({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }, {
      count: 8,
      kind: 'paper',
      colors: ['#d9a62e', '#f2dc9e', '#fff6d8'],
      spreadPx: 96,
      risePx: 26,
      durationMs: 480,
      sizePx: 6,
    });
  }
  if (!calm) {
    ctx.sfx('stamp');
    if (flashy) ctx.after(90, () => ctx.sfx('coin_gain'));
  }

  ctx.after(Math.round(1800 / rate), () => ctx.close());
  return true;
}

registerFxCue('leaderChange', playLeaderChange);