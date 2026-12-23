import { describe, expect, it } from "vitest";
import { costOfBuying } from "./buying.js";
import { PRICE_LEVEL_LIMITS, type PriceLevel } from "./price-levels.js";
import { quotePurchase, type Quote } from "./quote.js";

// The arithmetic of a quote. Which item, variant and source it is about is
// tested through the MCP tool (apps/mcp/src/quote.test.ts).

const levels = (...pairs: [unitPrice: number, quantity: number][]): PriceLevel[] => pairs.map(([unitPrice, quantity]) => ({ unitPrice, quantity }));
/** What the listed prices and the rest add up to, which has to be the whole purchase. */
const bought = (quote: Quote) => quote.prices.reduce((n, p) => n + p.buy, 0) + (quote.notShown?.buy ?? 0);

describe("a quote", () => {
  it("takes only what it needs of the last price (GitHub issue 21)", () => {
    const quote = quotePurchase(levels([27, 6], [28, 67], [30, 900], [31, 40]), 410)!;
    expect(quote).toEqual({
      listed: 1013,
      cost: { units: 410, total: 12_148, dearest: 30 },
      missing: 0,
      prices: [
        { unitPrice: 27, quantity: 6, buy: 6 },
        { unitPrice: 28, quantity: 67, buy: 67 },
        { unitPrice: 30, quantity: 900, buy: 337 },
        { unitPrice: 31, quantity: 40, buy: 0 },
      ],
      notShown: null,
      moreMayBeListed: false,
    });
    expect(quotePurchase(levels([3790, 390], [3795, 572], [3800, 10]), 400)!.cost).toEqual({ units: 400, total: 1_516_050, dearest: 3795 });
  });

  it("prices all there are when too few are listed", () => {
    const stock = levels([50, 3], [70, 4]);
    expect(quotePurchase(stock, 10)).toMatchObject({ listed: 7, missing: 3, cost: { units: 7, total: 430, dearest: 70 } });
    expect(quotePurchase(stock, 7)).toMatchObject({ listed: 7, missing: 0, cost: { units: 7, total: 430 } });
    expect(quotePurchase([], 10)).toBeNull();
    expect(quotePurchase(stock, 0)).toBeNull();
  });

  it("cuts the list of prices, never the cost", () => {
    const stock = levels(...Array.from({ length: 12 }, (_, i): [number, number] => [100 + i, 10]));
    const all = quotePurchase(stock, 75, 50)!;
    expect(all.notShown).toBeNull();
    for (const show of [0, 3, 8, 12]) {
      const quote = quotePurchase(stock, 75, show)!;
      expect(quote.cost).toEqual(costOfBuying(stock, 75));
      expect(quote.prices).toEqual(all.prices.slice(0, show));
      expect(bought(quote)).toBe(75);
    }
    expect(quotePurchase(stock, 75, 3)!.notShown).toEqual({ prices: 9, listed: 90, buy: 45 });
  });

  it("says when dearer units may exist that were never read", () => {
    const read = levels(...Array.from({ length: PRICE_LEVEL_LIMITS.levelsPerVariant }, (_, i): [number, number] => [i + 1, 1]));
    expect(quotePurchase(read, 600)).toMatchObject({ listed: 500, missing: 100, moreMayBeListed: true });
    expect(quotePurchase(read.slice(1), 600)).toMatchObject({ listed: 499, missing: 101, moreMayBeListed: false });
  });
});
