import { describe, expect, it } from 'vitest';
import { yearEndLeaderChange, yearEndRevealMs, yearEndRevealOrder, yearEndStepMs } from './fxYearEnd';

describe('F12 reveal order', () => {
  it('reveals the smallest total first and the winner last', () => {
    expect(
      yearEndRevealOrder([
        { playerId: 0, total: 120 },
        { playerId: 1, total: 640 },
        { playerId: 2, total: 330 },
        { playerId: 3, total: 40 },
      ]),
    ).toEqual([3, 0, 2, 1]);
  });

  it('breaks a tie by seat id so every client reveals in the same order', () => {
    expect(
      yearEndRevealOrder([
        { playerId: 2, total: 100 },
        { playerId: 1, total: 100 },
      ]),
    ).toEqual([1, 2]);
  });

  it('handles an empty report', () => {
    expect(yearEndRevealOrder([])).toEqual([]);
  });
});

describe('F12 drumroll timing', () => {
  it('steps 0.12 s at 1x and shrinks with the presentation speed', () => {
    expect(yearEndStepMs(1)).toBe(120);
    expect(yearEndStepMs(2)).toBe(60);
    expect(yearEndStepMs(8)).toBe(40);
    expect(yearEndStepMs(0)).toBe(120);
  });

  it('finishes a four-seat reveal in about 1.2 s at 1x', () => {
    // 3 steps + the last bar's growth (0.28 s) = 0.64 s of drumroll, inside the modal's wait.
    expect(yearEndRevealMs(4)).toBe(640);
    expect(yearEndRevealMs(1)).toBe(280);
    expect(yearEndRevealMs(0)).toBe(280);
    expect(yearEndRevealMs(4, 4)).toBeLessThan(yearEndRevealMs(4));
  });
});

describe('F12 首位交代 tag', () => {
  const assets = [
    { playerId: 0, total: 500 },
    { playerId: 1, total: 900 },
    { playerId: 2, total: 100 },
  ];

  it('is silent on the first settlement (no previous snapshot)', () => {
    expect(yearEndLeaderChange(assets, null)).toBe(false);
    expect(yearEndLeaderChange(assets, [])).toBe(false);
  });

  it('fires when the previous top seat lost the lead', () => {
    // Previous round: player 0 led (600 > 300 > 50); now player 1 leads.
    expect(yearEndLeaderChange(assets, [600, 300, 50])).toBe(true);
  });

  it('does not fire while the same seat stays on top', () => {
    expect(yearEndLeaderChange(assets, [100, 700, 20])).toBe(false);
  });
});