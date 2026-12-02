import { describe, expect, it } from 'vitest';
import type { Fx } from '../core/types';
import { stepGateAllowed, stepStopAt } from './stepPacing';

const dice: Fx = { t: 'dice', values: [4] };
const move: Fx = { t: 'move', playerId: 1, path: ['a', 'b'] };
const cash: Fx = { t: 'cash', playerId: 1, delta: 5, reason: '青マス' };
const say: Fx = { t: 'say', speaker: 'self', playerId: 1, text: 'どうも' };
const toast: Fx = { t: 'toast', text: '到着した' };
const turn: Fx = { t: 'turn', playerId: 0 };

describe('stepStopAt', () => {
  it('stops after the roll so the dice result can be read', () => {
    expect(stepStopAt([dice], 0)).toBe('end');
  });

  it('does not repeat the arrival row when the landing result is folded into it', () => {
    expect(stepStopAt([move, cash, say], 0)).toBeNull();
    expect(stepStopAt([move, cash, say], 1)).toBeNull();
    expect(stepStopAt([move, cash, say], 2)).toBe('end');
  });

  it('shows a lone arrival toast once, at the end', () => {
    expect(stepStopAt([move, toast], 0)).toBeNull();
    expect(stepStopAt([move, toast], 1)).toBe('end');
  });

  it('still stops at arrival when only a dialogue follows', () => {
    expect(stepStopAt([move, say], 0)).toBe('mid');
    expect(stepStopAt([move, say], 1)).toBeNull();
  });

  it('folds a card gained on arrival into one stop (R3)', () => {
    const cardGet: Fx = { t: 'card_get', playerId: 1, cardId: 'c1' };
    expect(stepStopAt([move, cardGet, turn], 0)).toBeNull();
    expect(stepStopAt([move, cardGet, turn], 2)).toBe('end');
  });

  it('stops at a turn handoff even when the only text is a spoken line', () => {
    expect(stepStopAt([turn, say], 1)).toBe('end');
  });

  it('never stops for dialogue or a month flip alone', () => {
    expect(stepStopAt([say], 0)).toBeNull();
    expect(stepStopAt([{ t: 'month', year: 1, month: 5 }], 0)).toBeNull();
    expect(stepStopAt([toast], 0)).toBeNull();
  });

  it('never stacks on the year-end or game-over screens (including their last fx)', () => {
    const settlement: Fx[] = [
      { t: 'cash', playerId: 1, delta: 5, reason: '決算' },
      { t: 'year_end', report: { year: 1, income: [], assets: [], headline: '' } },
    ];
    expect(stepStopAt(settlement, 0)).toBeNull();
    // Without the guard, the final index would stop on the cash row and sit over the dialog.
    expect(stepStopAt(settlement, 1)).toBeNull();
    const ending: Fx[] = [turn, { t: 'game_over', ranking: [0, 1] }];
    expect(stepStopAt(ending, 0)).toBeNull();
    expect(stepStopAt(ending, 1)).toBeNull();
  });

  it('stops after an auto-applied event sequence ends', () => {
    const event: Fx[] = [
      { t: 'event_open', eventId: 'e1', playerId: 1 },
      say,
      { t: 'event_close' },
    ];
    expect(stepStopAt(event, 2)).toBe('end');
  });

  it('ignores empty and out-of-range updates', () => {
    expect(stepStopAt([], 0)).toBeNull();
    expect(stepStopAt([dice], -1)).toBeNull();
    expect(stepStopAt([dice], 1)).toBeNull();
  });
});


describe('stepGateAllowed', () => {
  it('never stacks a slip on the choice-bearing event stage (R11)', () => {
    expect(stepGateAllowed('event', false)).toBe(false);
    expect(stepGateAllowed('event', true)).toBe(false);
    expect(stepGateAllowed('turn_start', true)).toBe(false);
    expect(stepGateAllowed('buy', false)).toBe(true);
  });
});
