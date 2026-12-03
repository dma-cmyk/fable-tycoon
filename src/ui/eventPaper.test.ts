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
    // events.json は 216 件。GAME_DATA はコード定義の取り立て屋イベント 2 件を足すので 218 件。
    // 新しいイベントを足したらここも更新する。
    const counts: Record<EventPaperVariant, number> = { default: 0, market: 0, extra: 0, festive: 0, fable: 0, season: 0 };
    for (const event of GAME_DATA.events) counts[eventPaperVariant({ ...event, monthly: event.monthly ?? false })] += 1;
    expect(counts).toEqual({ default: 62, market: 19, extra: 27, festive: 9, fable: 81, season: 20 });
    expect(Object.values(counts).reduce((sum, n) => sum + n, 0)).toBe(218);
  });
});