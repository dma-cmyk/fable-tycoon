import { describe, expect, it } from 'vitest';
import { GAME_DATA } from '../data/index';
import { eventPaperVariant, type EventPaperVariant } from './eventPaper';

const VARIANTS: EventPaperVariant[] = ['default', 'market', 'extra', 'festive', 'fable', 'season'];

function variantOf(id: string): EventPaperVariant {
  const event = GAME_DATA.events.find((entry) => entry.id === id);
  if (!event) throw new Error(`missing event: ${id}`);
  return eventPaperVariant(event);
}

describe('eventPaperVariant', () => {
  it('maps all events to a known variant, deterministically', () => {
    for (const event of GAME_DATA.events) {
      const first = eventPaperVariant(event);
      expect(VARIANTS).toContain(first);
      expect(eventPaperVariant(event)).toBe(first);
    }
  });

  it('follows the data rules (kind / monthly / headline)', () => {
    expect(variantOf('season-typhoon')).toBe('season'); // monthly → season
    expect(variantOf('naked-emperor-ai')).toBe('fable'); // kind=fable
    expect(variantOf('tulip-mania')).toBe('default'); // kind=history
    expect(variantOf('crypto-exchange-collapse')).toBe('extra'); // disaster/crisis
    expect(variantOf('ai-bubble-again')).toBe('market'); // market/economy
    expect(variantOf('season-songkran')).toBe('festive'); // festival
    expect(variantOf('season-hanami')).toBe('festive'); // festival with 高騰
  });

  it('keeps the mapping table stable', () => {
    // events.json は 251 件。GAME_DATA はコード定義の取り立て屋イベント 10 件（示談・没収・号外8本）を足すので 261 件。
    // ニュース・歴史の追加（177a の第1弾16件・第2弾35件）と取り立て屋の号外8本（177l）で紙面の内訳が変わったため、
    // 2026-12-03 に数え直した。新しいイベントを足したら同じ理由でここも更新する。
    const counts: Record<EventPaperVariant, number> = { default: 0, market: 0, extra: 0, festive: 0, fable: 0, season: 0 };
    for (const event of GAME_DATA.events) counts[eventPaperVariant({ ...event, monthly: event.monthly ?? false })] += 1;
    expect(counts).toEqual({ default: 90, market: 24, extra: 29, festive: 9, fable: 89, season: 20 });
    expect(Object.values(counts).reduce((sum, n) => sum + n, 0)).toBe(261);
  });
});