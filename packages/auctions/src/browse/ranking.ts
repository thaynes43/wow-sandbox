// The one rule that keeps noise off the top of a list (ADR-006):
//
//   Rankings count auctions, not units: an item is ranked by its third-cheapest
//   auction, and needs five auctions to be ranked at all.
//
// Neither one odd listing nor one huge stack can then move an item. Changes
// compare the third-cheapest auction with the third-cheapest a day earlier;
// the gap compares it with the middle auction. In a price order, items with
// fewer auctions come after the rest. No imports, so the browser bundle and the
// feed can both use it.

export const RANKING = {
  nthCheapest: 3,
  minAuctions: 5,
} as const;

/** The rule as the page states it, in the words of the columns it shows. */
export function rankingRule(withChange: boolean): string {
  const columns = withChange ? "“Change” and “Below median” go" : "“Below median” goes";
  return `${columns} by the third-cheapest auction, of the most listed variant. Items with fewer than ${RANKING.minAuctions} auctions come last.`;
}

/** Percent change between two ranking prices, one decimal, or null when either is missing. */
export function changePercent(from: number | null, to: number | null): number | null {
  if (from === null || to === null || from <= 0) return null;
  return Math.round((to / from - 1) * 1000) / 10;
}
