import { describe, expect, it } from 'vitest';
import { cashCue, isBigMoney, lossSeverity, moneyTier } from './fxMoney';

describe('big-money gating (F04/F05)', () => {
  it('needs max(18億, 6% of the purse)', () => {
    expect(isBigMoney(17, 100)).toBe(false);
    expect(isBigMoney(18, 100)).toBe(true);
    expect(isBigMoney(20, 400)).toBe(false); // 6% of 400 = 24
    expect(isBigMoney(24, 400)).toBe(true);
    expect(isBigMoney(0, 400)).toBe(false);
  });

  it('gains that already own a beat never fire F04', () => {
    for (const reason of ['目的地ボーナス', 'イベント', '取り立て', '物件購入', '買収', 'カード購入']) {
      expect(cashCue({ playerId: 0, delta: 80, reason }, 300)).toBeNull();
    }
  });

  it('a plain big gain becomes a money cue with the pre-delta purse', () => {
    expect(cashCue({ playerId: 2, delta: 42, reason: '青マス' }, 142)).toEqual({
      kind: 'money',
      playerId: 2,
      delta: 42,
      before: 100,
      reason: '青マス',
    });
  });

  it('only the listed loss reasons get the edge flash', () => {
    expect(cashCue({ playerId: 1, delta: -37, reason: '赤マス' }, 63)?.kind).toBe('loss');
    expect(cashCue({ playerId: 1, delta: -37, reason: 'スリ' }, 63)?.kind).toBe('loss');
    expect(cashCue({ playerId: 1, delta: -37, reason: 'イベント' }, 63)).toBeNull();
    expect(cashCue({ playerId: 1, delta: -37, reason: 'キング被害' }, 63)).toBeNull();
    expect(cashCue({ playerId: 1, delta: -37, reason: '物件購入' }, 63)).toBeNull();
  });

  it('small losses stay with the existing float text', () => {
    expect(cashCue({ playerId: 0, delta: -5, reason: '赤マス' }, 95)).toBeNull();
  });

  it('gain tiers scale the headline with the amount', () => {
    expect(moneyTier(18, 100)).toBe(1); // 1.0x threshold
    expect(moneyTier(30, 100)).toBe(2); // 1.67x
    expect(moneyTier(80, 100)).toBe(3); // 4.4x
    expect(moneyTier(1000, 100)).toBe(3);
  });

  it('loss severity is capped at half the purse', () => {
    expect(lossSeverity(-10, 100)).toBeCloseTo(0.1);
    expect(lossSeverity(-500, 100)).toBe(0.5);
    expect(lossSeverity(-10, 0)).toBe(0.5);
  });
});