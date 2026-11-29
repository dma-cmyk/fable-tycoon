import { describe, expect, it } from 'vitest';
import type { Fx } from '../../core/types';
import { eventResultStamp, isBigEventDelta } from './fxEventCue';

const cash = (playerId: number, delta: number): Fx => ({ t: 'cash', playerId, delta, reason: 'イベント' });
const say = (text: string): Fx => ({ t: 'say', speaker: 'narrator', text });
const open = (playerId: number): Fx => ({ t: 'event_open', eventId: 'evt', playerId });

describe('eventResultStamp (F03)', () => {
  it('calls a large gain 大儲け！ and keeps the net amount', () => {
    const update: Fx[] = [open(0), say('…'), cash(0, 64), { t: 'event_close' }];
    const stamp = eventResultStamp(update, 0, 300);
    expect(stamp).toMatchObject({ label: '大儲け！', tone: 'win', delta: 64, big: true, reason: 'cash' });
  });

  it('calls a large loss 大損！', () => {
    const update: Fx[] = [open(1), cash(1, -58), { t: 'event_close' }];
    expect(eventResultStamp(update, 1, 200)).toMatchObject({ label: '大損！', tone: 'loss', delta: -58, big: true });
  });

  it('keeps small money as 儲け！/損！ (not 大)', () => {
    const update: Fx[] = [open(0), cash(0, 5), { t: 'event_close' }];
    expect(eventResultStamp(update, 0, 400)).toMatchObject({ label: '儲け！', tone: 'win', big: false });
    const smallLoss: Fx[] = [open(0), cash(0, -4), { t: 'event_close' }];
    expect(eventResultStamp(smallLoss, 0, 400)).toMatchObject({ label: '損！', tone: 'loss' });
  });

  it('only counts the acting player’s cash', () => {
    const update: Fx[] = [open(0), cash(0, 12), cash(1, -40), cash(2, -40), { t: 'event_close' }];
    expect(eventResultStamp(update, 0, 100)?.delta).toBe(12);
  });

  it('sums several cash beats of one event', () => {
    const update: Fx[] = [cash(0, 30), cash(0, -8), { t: 'event_close' }];
    expect(eventResultStamp(update, 0, 100)?.delta).toBe(22);
  });

  it('stops at event_close (the next event’s cash is not this result)', () => {
    const update: Fx[] = [cash(0, 10), { t: 'event_close' }, cash(0, 90)];
    expect(eventResultStamp(update, 0, 100)?.delta).toBe(10);
  });

  it('falls back to the card / market / city / skip markers when no money moved', () => {
    const withCard: Fx[] = [{ t: 'card_get', playerId: 0, cardId: 'tariff' }];
    expect(eventResultStamp(withCard, 0, 100)).toMatchObject({ label: 'カード獲得！', reason: 'card', delta: 0 });
    const withIndustry: Fx[] = [{ t: 'industry', industry: 'tech', mult: 1.5, label: 'AIバブル' }];
    expect(eventResultStamp(withIndustry, 0, 100)).toMatchObject({ label: '市場激変！', reason: 'industry' });
    const withCity: Fx[] = [{ t: 'city_mod', cityId: 'lisbon', mult: 2, years: 1, label: 'バブル', kind: 'boom' }];
    expect(eventResultStamp(withCity, 0, 100)).toMatchObject({ label: '都市激変！', reason: 'city' });
    expect(eventResultStamp([{ t: 'skip', playerId: 0 }], 0, 100)).toMatchObject({ label: '大事件！', reason: 'skip' });
  });

  it('calls a flavour-only event 痛み分け', () => {
    const update: Fx[] = [open(0), say('話だけのイベント'), { t: 'event_close' }];
    expect(eventResultStamp(update, 0, 100)).toMatchObject({ label: '痛み分け', tone: 'neutral', delta: 0, big: false });
  });

  it('returns null for an empty update', () => {
    expect(eventResultStamp([], 0, 100)).toBeNull();
  });

  it('is deterministic for the same update (online fairness)', () => {
    const update: Fx[] = [open(0), cash(0, -31), { t: 'event_close' }];
    expect(eventResultStamp(update, 0, 240)).toEqual(eventResultStamp(update, 0, 240));
  });
});

describe('isBigEventDelta', () => {
  it('uses 20億 as the floor', () => {
    expect(isBigEventDelta(19, 0)).toBe(false);
    expect(isBigEventDelta(20, 0)).toBe(true);
    expect(isBigEventDelta(-20, 0)).toBe(true);
  });

  it('grows with the purse (5%)', () => {
    expect(isBigEventDelta(40, 1000)).toBe(false);
    expect(isBigEventDelta(50, 1000)).toBe(true);
  });
});

describe('F03 stamp is silent', () => {
  // The result narration is the one line that must be heard (plan §12 decision 5).
  const sources = import.meta.glob('./fxEventCue.ts', { query: '?raw', import: 'default', eager: true }) as Record<
    string,
    string
  >;
  it('never plays a sound in the result renderer', () => {
    const source = Object.values(sources)[0] ?? '';
    const start = source.indexOf('export function playEventResult');
    expect(start).toBeGreaterThan(-1);
    const body = source.slice(start);
    expect(body).not.toMatch(/sfx\(/);
  });
});
