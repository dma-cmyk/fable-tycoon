import { describe, expect, it } from 'vitest';
import type { FxRect } from './fxTypes';
import {
  LEADER_BANNER_COOLDOWN_MS,
  leaderBandRect,
  leaderChromeBottom,
  leaderOf,
  trackLeader,
  trailClass,
} from './fxRank';

const viewport = (width: number, height: number): FxRect => ({
  left: 0,
  top: 0,
  right: width,
  bottom: height,
  width,
  height,
});

const box = (left: number, top: number, width: number, height: number): FxRect => ({
  left,
  top,
  right: left + width,
  bottom: top + height,
  width,
  height,
});

describe('F06 leaderOf', () => {
  it('takes the highest total assets', () => {
    expect(
      leaderOf([
        { id: 0, worth: 120 },
        { id: 1, worth: 340 },
        { id: 2, worth: 44 },
      ]),
    ).toBe(1);
  });

  it('breaks a tie by the lower seat id, exactly like renderRanking', () => {
    expect(
      leaderOf([
        { id: 3, worth: 90 },
        { id: 2, worth: 90 },
      ]),
    ).toBe(2);
  });

  it('returns null for no seats and ignores non-finite totals', () => {
    expect(leaderOf([])).toBeNull();
    expect(leaderOf([{ id: 2, worth: Number.NaN }])).toBeNull();
    // A non-finite total cannot win: it is a broken number, not a fortune.
    expect(
      leaderOf([
        { id: 1, worth: Number.POSITIVE_INFINITY },
        { id: 0, worth: 10 },
      ]),
    ).toBe(0);
  });
});

describe('F06 leader change detection', () => {
  const seats = (a: number, b: number) => [
    { id: 0, worth: a },
    { id: 1, worth: b },
  ];

  it('records the first snapshot without a banner', () => {
    const { next, change } = trackLeader({ entry: null, seats: seats(10, 20), nowMs: 1000 });
    expect(next.leader).toBe(1);
    expect(change).toBeNull();
  });

  it('banners once when the top seat flips', () => {
    const first = trackLeader({ entry: null, seats: seats(10, 20), nowMs: 1000 });
    const second = trackLeader({ entry: first.next, seats: seats(30, 20), nowMs: 2000 });
    expect(second.change).toEqual({ fromId: 1, toId: 0 });
    expect(second.next.leader).toBe(0);
  });

  it('stays quiet when the same seat keeps the lead', () => {
    const first = trackLeader({ entry: null, seats: seats(10, 20), nowMs: 1000 });
    const second = trackLeader({ entry: first.next, seats: seats(12, 20), nowMs: 2000 });
    expect(second.change).toBeNull();
  });

  it('still stores the new leader when suppressed, so a hidden flip never pops up later', () => {
    const first = trackLeader({ entry: null, seats: seats(10, 20), nowMs: 1000 });
    const hidden = trackLeader({ entry: first.next, seats: seats(30, 20), nowMs: 2000, suppressed: true });
    expect(hidden.change).toBeNull();
    expect(hidden.next.leader).toBe(0);
    // The next identical state has nothing to announce: the flip was consumed while hidden.
    const later = trackLeader({ entry: hidden.next, seats: seats(30, 20), nowMs: 4000 });
    expect(later.change).toBeNull();
  });

  it('enforces the 8 s cooldown and leaves shownAt untouched when it blocks', () => {
    const first = trackLeader({ entry: null, seats: seats(20, 10), nowMs: 0 });
    const flip = trackLeader({
      entry: { ...first.next, shownAt: 1000 },
      seats: seats(10, 20),
      nowMs: 1000 + LEADER_BANNER_COOLDOWN_MS,
    });
    expect(flip.change).toEqual({ fromId: 0, toId: 1 });
    expect(flip.next.shownAt).toBe(1000);
    const quickBack = trackLeader({
      entry: { ...flip.next, shownAt: 2000 },
      seats: seats(30, 20),
      nowMs: 2000 + LEADER_BANNER_COOLDOWN_MS - 1,
      cooldownMs: LEADER_BANNER_COOLDOWN_MS,
    });
    expect(quickBack.change).toBeNull();
    expect(quickBack.next.leader).toBe(0);
    const afterCooldown = trackLeader({
      entry: { ...quickBack.next, leader: 1, shownAt: 2000 },
      seats: seats(30, 20),
      nowMs: 2000 + LEADER_BANNER_COOLDOWN_MS,
      cooldownMs: LEADER_BANNER_COOLDOWN_MS,
    });
    expect(afterCooldown.change).toEqual({ fromId: 1, toId: 0 });
  });
});

describe('F06 band geometry', () => {
  it('centres the band under the top chrome', () => {
    const rect = leaderBandRect(viewport(360, 748), 120, null, 344, 66);
    expect(rect).not.toBeNull();
    expect(rect!.left).toBe(8);
    expect(rect!.top).toBe(128);
    expect(rect!.width).toBe(344);
  });

  it('drops below a subtitle that sits at the top (purchase sheet)', () => {
    const message = box(8, 110, 344, 60);
    const rect = leaderBandRect(viewport(360, 748), 112, message, 344, 66);
    expect(rect).not.toBeNull();
    expect(rect!.top).toBe(178);
  });

  it('declines when no clear band fits above the subtitle', () => {
    const message = box(8, 8, 344, 700);
    expect(leaderBandRect(viewport(360, 748), 8, message, 344, 66)).toBeNull();
  });

  it('clears the rank strip when it sits below the top bar (phone)', () => {
    expect(leaderChromeBottom(box(0, 0, 360, 56), box(6, 62, 348, 50))).toBe(112);
    // PC: the ranking strip lives inside the top bar, so the bar's own bottom wins.
    expect(leaderChromeBottom(box(0, 0, 1280, 96), box(700, 20, 560, 60))).toBe(96);
    expect(leaderChromeBottom(null, null)).toBeNull();
  });
});

describe('F23 trail class', () => {
  it('names the direction, except in 控えめ', () => {
    expect(trailClass('up', 'flashy')).toBe('is-moved-up');
    expect(trailClass('down', 'standard')).toBe('is-moved-down');
    expect(trailClass('up', 'calm')).toBe('');
    expect(trailClass(null, 'flashy')).toBe('');
  });
});