/**
 * A price quote shared by the station sheet and the card-shop preview.
 *
 * The engine charges and gates purchases on the unrounded `purchasePrice` / `yearScale`
 * value. Labels show the rounded number, so both must be kept together: comparing cash
 * against the rounded label made a 20.4億 property look buyable at 20億 and let the engine
 * reject the purchase.
 */
export interface PriceQuote {
  /** Amount the engine actually charges / compares against cash. */
  exact: number;
  /** Rounded amount shown in the UI. */
  price: number;
  /** Cash covers the exact amount (same test the engine uses). */
  affordable: boolean;
}

export function priceQuote(exactPrice: number, cash: number): PriceQuote {
  return {
    exact: exactPrice,
    price: Math.round(exactPrice),
    affordable: cash >= exactPrice,
  };
}
