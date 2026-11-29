import { describe, expect, it } from 'vitest';
import {
  formatDelta,
  formatOku,
  formatOkuCompact,
  formatOkuCompactShort,
  formatOkuShort,
} from './formatMoney';

describe('formatOkuCompact', () => {
  it('keeps the 億 range exact', () => {
    expect(formatOkuCompact(0)).toBe('0億円');
    expect(formatOkuCompact(30)).toBe('30億円');
    expect(formatOkuCompact(999)).toBe('999億円');
    expect(formatOkuCompact(1234)).toBe('1,234億円');
    expect(formatOkuCompact(9999)).toBe('9,999億円');
  });

  it('rounds to whole 億 before choosing a shape', () => {
    expect(formatOkuCompact(9999.6)).toBe('1兆円');
    expect(formatOkuCompact(999.4)).toBe('999億円');
    expect(formatOkuCompact(-9999.6)).toBe('▲1兆円');
  });

  it('shortens 兆 to one or two decimals', () => {
    expect(formatOkuCompact(10000)).toBe('1兆円');
    expect(formatOkuCompact(12000)).toBe('1.2兆円');
    expect(formatOkuCompact(12345)).toBe('1.23兆円');
    expect(formatOkuCompact(12480)).toBe('1.25兆円');
    expect(formatOkuCompact(99999)).toBe('10兆円');
    expect(formatOkuCompact(123456)).toBe('12.3兆円');
    expect(formatOkuCompact(1234567)).toBe('123兆円');
  });

  it('keeps the negative marker and drops 円 only when the slot would overflow', () => {
    expect(formatOkuCompact(-30)).toBe('▲30億円');
    expect(formatOkuCompact(-1234)).toBe('▲1,234億');
    expect(formatOkuCompact(-12345)).toBe('▲1.23兆円');
    expect(formatOkuCompact(-123456)).toBe('▲12.3兆円');
    expect(formatOkuCompact(-9999)).toBe('▲9,999億');
  });

  it('is shorter than the full form above 1兆 and identical below', () => {
    expect(formatOku(12345)).toBe('1兆2,345億円');
    expect(formatOkuCompact(12345)).toBe('1.23兆円');
    for (const value of [0, 30, 999, 1234, 9999]) {
      expect(formatOkuCompact(value)).toBe(formatOku(value));
    }
  });

  it('drops 円 for chips', () => {
    expect(formatOkuCompactShort(12345)).toBe('1.23兆');
    expect(formatOkuCompactShort(1234)).toBe('1,234億');
    expect(formatOkuCompactShort(0)).toBe('0億');
  });
});

describe('formatOkuCompact invariants', () => {
  it('always renders a short, parseable 億/兆 string', () => {
    let seed = 12345;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    for (let i = 0; i < 4000; i += 1) {
      const value = Math.round((rand() - 0.5) * 2 * 1e8);
      const text = formatOkuCompact(value);
      expect(text).toMatch(/^▲?[\d,.]+(兆|億)円$/);
      // 7 chars: ▲ + 5 digits/decimals + 億/兆 (+円), the widest HUD slot at 360px.
      expect(text.length).toBeLessThanOrEqual(7);
      const numeric = Number(text.replace('▲', '-').replace('兆円', '').replace('億円', '').replace(/,/g, '')) *
        (text.includes('兆') ? 10000 : 1);
      expect(Math.abs(numeric - value)).toBeLessThanOrEqual(Math.abs(value) * 0.005 + 1);
    }
  });
});

describe('formatDelta / formatOkuShort stay unchanged', () => {
  it('keeps full precision for detail views and floats', () => {
    expect(formatOkuShort(12345)).toBe('1兆2,345億');
    expect(formatDelta(12)).toBe('+12億');
    expect(formatDelta(-12)).toBe('▲12億');
    expect(formatDelta(0)).toBe('±0億');
  });
});