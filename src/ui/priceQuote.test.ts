import { describe, expect, it } from 'vitest';
import { priceQuote } from './priceQuote';

describe('priceQuote', () => {
  it('uses the unrounded price for affordability while showing the rounded one', () => {
    // 20.4億 displays as 20億, but 20億 of cash is not enough (the engine compares 20.4).
    expect(priceQuote(20.4, 20)).toEqual({ exact: 20.4, price: 20, affordable: false });
    expect(priceQuote(20.4, 20.4)).toMatchObject({ price: 20, affordable: true });
    // 19.5億 rounds up to 20億, but 20億 of cash is enough.
    expect(priceQuote(19.5, 20)).toMatchObject({ price: 20, affordable: true });
  });
});
