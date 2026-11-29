import { describe, expect, it } from 'vitest';
import { isFinalYearOpening, isFinalStretch } from '../../core/years';
import { coronationAfterTalk, coronationPlan, coronationStage, GAME_OVER_OPENING, finalYearExtras } from './fxCeremony';
import type { FxRect } from './fxTypes';

const box = (left: number, top: number, width: number, height: number): FxRect => ({
  left,
  top,
  right: left + width,
  bottom: top + height,
  width,
  height,
});

describe('F11 coronation plan', () => {
  it('marks a local winner and plays win', () => {
    const plan = coronationPlan([2, 0, 1, 3], [2]);
    expect(plan?.cue).toEqual({ kind: 'coronation', winnerId: 2, isLocalWinner: true });
    expect(plan?.sfx).toBe('win');
  });

  it('plays lose only when every local seat finished last', () => {
    expect(coronationPlan([2, 0, 1, 3], [3])?.sfx).toBe('lose');
    // A local seat mid-table is not "last".
    expect(coronationPlan([2, 0, 1, 3], [1])?.sfx).toBe('goal_fanfare');
    // Hotseat: one local won, so win outranks the other local being last.
    expect(coronationPlan([2, 0, 1, 3], [3, 2])?.sfx).toBe('win');
  });

  it('uses the neutral fanfare for spectators and empty rankings', () => {
    expect(coronationPlan([1, 0], [])?.sfx).toBe('goal_fanfare');
    expect(coronationPlan([], [0])).toBeNull();
  });

  it('labels the cue with the authoritative winner', () => {
    expect(coronationPlan([3, 1, 2, 0], [0])?.cue.winnerId).toBe(3);
    expect(coronationPlan([3, 1, 2, 0], [0])?.cue.isLocalWinner).toBe(false);
  });
});

describe('F11 sequencing (report 145 M1)', () => {
  const ranking = [2, 0, 1, 3];

  it('never crowns a winner before the ending conversation has revealed one', () => {
    // A skipped (or otherwise unfinished) talk goes straight to the result board: no crown,
    // no winner portrait, and none of the win/lose/fanfare SE before the reveal.
    expect(coronationAfterTalk(false, ranking, [2])).toBeNull();
    expect(coronationAfterTalk(false, ranking, [3])).toBeNull();
    expect(coronationAfterTalk(false, ranking, [])).toBeNull();
  });

  it('crowns after a completed conversation, with the same plan and SE', () => {
    const after = coronationAfterTalk(true, ranking, [2]);
    const plan = coronationPlan(ranking, [2]);
    expect(after).toEqual(plan);
    expect(after?.cue.winnerId).toBe(2);
    expect(after?.sfx).toBe('win');
  });

  it('opens the game_over flow with a neutral curtain, never a win/lose cue', () => {
    // The opening must not name anybody: the talk owns the last→first reveal. Pinning the exact
    // banner and SE makes an accidental name / win / lose stinger in the pre-show fail here.
    expect(GAME_OVER_OPENING.banner).toBe('📜 決算発表');
    expect(GAME_OVER_OPENING.sfx).toBe('stamp');
    expect(GAME_OVER_OPENING.sfx).not.toBe('win');
    expect(GAME_OVER_OPENING.sfx).not.toBe('lose');
  });
});

describe('F11 stage geometry', () => {
  const safe = box(0, 0, 360, 748);

  it('uses the full safe area when no subtitle or control is in the way', () => {
    expect(coronationStage(safe, null, null)).toEqual(safe);
  });

  it('ends above a subtitle that is still on its read hold', () => {
    const message = box(8, 600, 344, 120);
    const stage = coronationStage(safe, message);
    expect(stage.bottom).toBe(592);
    expect(stage.height).toBe(592);
  });

  it('keeps the full stage when the blocker sits high enough to ignore', () => {
    expect(coronationStage(safe, box(8, 60, 344, 60), null)).toEqual(safe);
  });

  it('ends above the primary button too (the one control kept reachable)', () => {
    const primary = box(40, 660, 280, 56);
    const stage = coronationStage(safe, null, primary);
    expect(stage.bottom).toBe(652);
  });

  it('takes the highest of several blockers', () => {
    const message = box(8, 600, 344, 120);
    const primary = box(40, 640, 280, 56);
    expect(coronationStage(safe, message, primary).bottom).toBe(592);
  });

  it('never shrinks below a 120 px stage', () => {
    const stage = coronationStage(safe, box(8, 100, 344, 40), null);
    expect(stage.height).toBe(120);
  });
});

describe('F15 final-year additions', () => {
  it('adds the gold wave only in 派手', () => {
    expect(finalYearExtras('flashy', false)).toEqual({ wave: true, slam: true, stamp: true });
    expect(finalYearExtras('standard', false)).toEqual({ wave: false, slam: true, stamp: false });
    expect(finalYearExtras('calm', false)).toEqual({ wave: false, slam: false, stamp: false });
  });

  it('drops every addition under reduced motion, whatever the setting', () => {
    expect(finalYearExtras('flashy', true)).toEqual({ wave: false, slam: false, stamp: false });
    expect(finalYearExtras('standard', true)).toEqual({ wave: false, slam: false, stamp: false });
  });
});

describe('F15 final-year trigger', () => {
  it('opens once at the first month of the final year (5-year game)', () => {
    const view = { config: { years: 5 } };
    expect(isFinalYearOpening({ ...view, year: 4, month: 4 })).toBe(false);
    expect(isFinalYearOpening({ ...view, year: 5, month: 4 })).toBe(true);
    expect(isFinalYearOpening({ ...view, year: 5, month: 7 })).toBe(false);
    expect(isFinalStretch({ ...view, year: 5, month: 4 })).toBe(false);
  });

  it('calls the last three months of a 1-year game 最終盤', () => {
    const view = { config: { years: 1 } };
    expect(isFinalYearOpening({ ...view, year: 1, month: 1 })).toBe(true);
    expect(isFinalYearOpening({ ...view, year: 1, month: 3 })).toBe(false);
    expect(isFinalStretch({ ...view, year: 1, month: 1 })).toBe(true);
  });

  it('never opens in an unlimited game until an end is declared', () => {
    const view = { config: { years: 0 }, year: 12, month: 4 };
    expect(isFinalYearOpening(view)).toBe(false);
    expect(isFinalYearOpening({ ...view, finalYear: 12 })).toBe(true);
  });
});