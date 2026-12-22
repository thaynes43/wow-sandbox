import type { PriceLevel } from "./price-levels.js";

// What buying a number of units would really cost: walk up the listings from
// the cheapest, as a buyer would.

export interface PurchaseCost {
  units: number;
  /** Copper for all of them. */
  total: number;
  /** The dearest unit in the purchase. */
  dearest: number;
}

/** Null when fewer than `units` are listed. `levels` must be cheapest first. */
export function costOfBuying(levels: readonly PriceLevel[], units: number): PurchaseCost | null {
  if (!Number.isSafeInteger(units) || units <= 0) return null;
  let left = units;
  let total = 0;
  for (const level of levels) {
    const take = Math.min(left, level.quantity);
    total += take * level.unitPrice;
    left -= take;
    if (left === 0) return { units, total, dearest: level.unitPrice };
  }
  return null;
}
