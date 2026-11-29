import { describe, expect, it } from 'vitest';
import type { SquareKind } from '../../core/types';
import type { FxRect } from './fxTypes';
import {
  dustColors,
  fitCityFontSize,
  goalCardLayout,
  goalWaveDelays,
  landingTone,
  rouletteStepMs,
  SEASON_TONE,
  seasonOfMonth,
} from './fxWorld';

const viewport = (width: number, height: number): FxRect => ({
  left: 0,
  top: 0,
  right: width,
  bottom: height,
  width,
  height,
});

describe('F17 landing tone', () => {
  it('gives every square kind its own ink and never returns undefined', () => {
    const kinds: SquareKind[] = ['city', 'blue', 'red', 'yellow', 'news', 'shop', 'warp', 'portal'];
    const rings = kinds.map((kind) => landingTone(kind).ring);
    expect(rings.every((ring) => typeof ring === 'string' && ring.length > 0)).toBe(true);
    expect(landingTone('blue').ring).not.toBe(landingTone('red').ring);
    expect(landingTone('shop').ring).not.toBe(landingTone('red').ring);
    // A future SquareKind still paints something rather than throwing.
    expect(landingTone('mystery' as SquareKind)).toEqual(landingTone('city'));
  });
});

describe('F20 dust tone', () => {
  it('separates rail dust from walking dust and keeps the plane white', () => {
    expect(dustColors('train')).not.toEqual(dustColors('walk'));
    expect(dustColors('plane')).toContain('#ffffff');
    for (const vehicle of ['walk', 'train', 'ship', 'plane'] as const) {
      expect(dustColors(vehicle).length).toBeGreaterThan(0);
    }
  });
});

describe('F22 season of month', () => {
  it('maps the April-start school year', () => {
    expect(seasonOfMonth(4)).toBe('spring');
    expect(seasonOfMonth(5)).toBe('spring');
    expect(seasonOfMonth(6)).toBe('summer');
    expect(seasonOfMonth(8)).toBe('summer');
    expect(seasonOfMonth(9)).toBe('autumn');
    expect(seasonOfMonth(11)).toBe('autumn');
    expect(seasonOfMonth(12)).toBe('winter');
    expect(seasonOfMonth(1)).toBe('winter');
    expect(seasonOfMonth(3)).toBe('winter');
  });

  it('clamps out-of-range months instead of returning nothing', () => {
    expect(seasonOfMonth(0)).toBe('winter');
    expect(seasonOfMonth(13)).toBe('winter');
    expect(seasonOfMonth(Number.NaN)).toBe('winter');
  });

  it('has a seal kanji and ink for every season', () => {
    for (const key of ['spring', 'summer', 'autumn', 'winter'] as const) {
      expect(SEASON_TONE[key].kanji).toHaveLength(1);
      expect(SEASON_TONE[key].ink).toContain('var(');
    }
  });
});

describe('F08 goal fireworks', () => {
  it('adds two extra waves on a capable device and one on a phone / 4 GB device', () => {
    expect(goalWaveDelays('flashy', false, 1)).toEqual([350, 700]);
    expect(goalWaveDelays('flashy', true, 1)).toEqual([350]);
    expect(goalWaveDelays('standard', true, 1)).toEqual([350]);
  });

  it('has no extra wave in 控えめ and follows the presentation speed', () => {
    expect(goalWaveDelays('calm', false, 1)).toEqual([]);
    expect(goalWaveDelays('calm', true, 1)).toEqual([]);
    expect(goalWaveDelays('flashy', false, 2)).toEqual([175, 350]);
    expect(goalWaveDelays('flashy', false, 8)[0]).toBeGreaterThanOrEqual(40);
  });
});

describe('F08 placard geometry', () => {
  it('centres the card and keeps it clear of the message window', () => {
    const bounds = viewport(360, 748);
    const message: FxRect = { left: 6, top: 534, right: 354, bottom: 616, width: 348, height: 82 };
    const layout = goalCardLayout(bounds, message, 300, 128);
    expect(layout.left).toBe(30);
    expect(layout.top + 128).toBeLessThanOrEqual(message.top);
  });

  it('slides below a message window that sits at the top', () => {
    const bounds = viewport(360, 748);
    const message: FxRect = { left: 6, top: 20, right: 354, bottom: 260, width: 348, height: 240 };
    const layout = goalCardLayout(bounds, message, 300, 128);
    expect(layout.top).toBeGreaterThan(message.bottom);
    expect(layout.top + 128).toBeLessThanOrEqual(bounds.bottom);
  });

  it('stays inside a short landscape viewport', () => {
    const bounds = viewport(844, 390);
    const layout = goalCardLayout(bounds, null, 352, 128);
    expect(layout.left).toBeGreaterThanOrEqual(bounds.left);
    expect(layout.left + 352).toBeLessThanOrEqual(bounds.right);
    expect(layout.top).toBeGreaterThanOrEqual(bounds.top);
    expect(layout.top + 128).toBeLessThanOrEqual(bounds.bottom);
  });
});

describe('F08 city headline sizing', () => {
  it('shrinks the longest city names and caps short ones', () => {
    const big = fitCityFontSize('パリ', 264);
    const long = fitCityFontSize('ペトロパブロフスク・カムチャツキー', 264);
    expect(big).toBe(30);
    expect(long).toBeLessThan(big);
    expect(long).toBeGreaterThanOrEqual(13);
    expect(fitCityFontSize('', 264)).toBe(30);
    expect(fitCityFontSize('ア'.repeat(80), 200)).toBe(13);
  });
});

describe('F21 roulette pacing', () => {
  it('stays at 70 ms through the fast phase and slows to 180 ms at the stop', () => {
    expect(rouletteStepMs(0, 1050, 1)).toBe(70);
    expect(rouletteStepMs(600, 1050, 1)).toBe(70);
    expect(rouletteStepMs(1049, 1050, 1)).toBeGreaterThanOrEqual(170);
    expect(rouletteStepMs(1050, 1050, 1)).toBe(180);
  });

  it('is monotonic through the slow-down', () => {
    let previous = 0;
    for (const elapsed of [640, 700, 760, 820, 900, 1000, 1050]) {
      const step = rouletteStepMs(elapsed, 1050, 1);
      expect(step).toBeGreaterThanOrEqual(previous);
      previous = step;
    }
  });

  it('keeps the old even cadence at 2x and above', () => {
    expect(rouletteStepMs(1049, 525, 2)).toBe(70);
    expect(rouletteStepMs(1049, 262, 4)).toBe(70);
  });

  it('never exceeds the slow cap even with a tiny spin budget', () => {
    expect(rouletteStepMs(10, 100, 1)).toBeLessThanOrEqual(180);
    expect(rouletteStepMs(10, 100, 1)).toBeLessThan(180);
  });
});
