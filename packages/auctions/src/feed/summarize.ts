// Turns Blizzard's auction listings into one row per item variant (ADR-003).
//
// A variant is the item id plus its bonus id (0 for none); Forever expresses
// random suffixes as a single bonus id. An auction with more than one bonus id
// cannot be keyed that way, so it is left out on purpose and counted.
// `modifiers` and `context` are ignored: they do not separate prices.
//
// Prices are per unit, in copper. Non-commodity auctions carry `buyout` for the
// whole auction (quantity has always been 1), commodities carry `unit_price`.
// The median is over units, so a stack of 200 weighs more than a single.
// Bid-only auctions count towards auctions and quantity but not prices.
// Price levels are every distinct unit buyout of a variant with the units
// listed at it, cheapest first; bid-only listings have none.
// The two ranking prices count auctions, not units (ADR-006): the
// third-cheapest and the middle auction of at least RANKING.minAuctions.

import { RANKING } from "../browse/ranking.js";

export interface PriceRow {
  itemId: number;
  suffixId: number;
  auctions: number;
  quantity: number;
  minUnitBuyout: number | null;
  medianUnitBuyout: number | null;
  /** Unit price of the third-cheapest auction; null with too few auctions to rank. */
  thirdUnitBuyout: number | null;
  /** Unit price of the middle auction; null with too few auctions to rank. */
  middleUnitBuyout: number | null;
}

export interface LevelRow {
  itemId: number;
  suffixId: number;
  unitPrice: number;
  quantity: number;
  /** Separate auctions at this price. For the deal rule only; not stored (ADR-010). */
  auctions: number;
}

export interface Summary {
  rows: PriceRow[];
  levels: LevelRow[];
  /** Listings read from the auctions endpoint. */
  auctionCount: number;
  /** Listings read from the commodities endpoint. */
  commodityCount: number;
  /** Auctions left out because they carry more than one bonus id. */
  multiBonus: number;
  /** Listings left out because a field was missing or out of range. */
  invalid: number;
  /** Listings with no buyout (bid only). */
  bidOnly: number;
}

const MAX_ID = 2_147_483_647;
const MAX_QUANTITY = 1_000_000;

const isId = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0 && (v as number) <= MAX_ID;
const isPrice = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;

interface Group {
  auctions: number;
  quantity: number;
  // Parallel arrays: unit price and the units at that price.
  prices: number[];
  units: number[];
}

export class Summarizer {
  private groups = new Map<number, Map<number, Group>>();
  private stats = { auctionCount: 0, commodityCount: 0, multiBonus: 0, invalid: 0, bidOnly: 0 };

  private group(itemId: number, suffixId: number): Group {
    let byItem = this.groups.get(itemId);
    if (!byItem) this.groups.set(itemId, (byItem = new Map()));
    let group = byItem.get(suffixId);
    if (!group) byItem.set(suffixId, (group = { auctions: 0, quantity: 0, prices: [], units: [] }));
    return group;
  }

  private add(itemId: number, suffixId: number, quantity: number, unitPrice: number | null): void {
    const group = this.group(itemId, suffixId);
    group.auctions++;
    group.quantity += quantity;
    if (unitPrice === null) {
      this.stats.bidOnly++;
      return;
    }
    group.prices.push(unitPrice);
    group.units.push(quantity);
  }

  /** Listings from `/auctions/{house}`. */
  addAuctions(list: readonly unknown[]): void {
    for (const raw of list) {
      this.stats.auctionCount++;
      const a = raw as { item?: { id?: unknown; bonus_lists?: unknown }; quantity?: unknown; buyout?: unknown } | null;
      const itemId = a?.item?.id;
      const quantity = a?.quantity;
      if (!isId(itemId) || !Number.isInteger(quantity) || (quantity as number) < 1 || (quantity as number) > MAX_QUANTITY) {
        this.stats.invalid++;
        continue;
      }
      const bonus = a!.item!.bonus_lists;
      let suffixId = 0;
      if (bonus !== undefined) {
        if (!Array.isArray(bonus) || !bonus.every(isId)) {
          this.stats.invalid++;
          continue;
        }
        if (bonus.length > 1) {
          this.stats.multiBonus++;
          continue;
        }
        suffixId = (bonus[0] as number | undefined) ?? 0;
      }
      const buyout = a!.buyout;
      if (buyout !== undefined && buyout !== null && !isPrice(buyout)) {
        this.stats.invalid++;
        continue;
      }
      const unit = isPrice(buyout) ? Math.max(1, Math.round(buyout / (quantity as number))) : null;
      this.add(itemId, suffixId, quantity as number, unit);
    }
  }

  /** Listings from `/auctions/{house}/commodities`. */
  addCommodities(list: readonly unknown[]): void {
    for (const raw of list) {
      this.stats.commodityCount++;
      const a = raw as { item?: { id?: unknown }; quantity?: unknown; unit_price?: unknown } | null;
      const itemId = a?.item?.id;
      const quantity = a?.quantity;
      const unit = a?.unit_price;
      if (!isId(itemId) || !Number.isInteger(quantity) || (quantity as number) < 1 || (quantity as number) > MAX_QUANTITY || !isPrice(unit)) {
        this.stats.invalid++;
        continue;
      }
      this.add(itemId, 0, quantity as number, unit);
    }
  }

  finish(): Summary {
    const rows: PriceRow[] = [];
    const levels: LevelRow[] = [];
    for (const [itemId, byItem] of this.groups) {
      for (const [suffixId, g] of byItem) {
        const atPrice = new Map<number, LevelRow>();
        for (let i = 0; i < g.prices.length; i++) {
          const unitPrice = g.prices[i]!;
          let level = atPrice.get(unitPrice);
          if (!level) atPrice.set(unitPrice, (level = { itemId, suffixId, unitPrice, quantity: 0, auctions: 0 }));
          level.quantity += g.units[i]!;
          level.auctions++;
        }
        for (const level of atPrice.values()) levels.push(level);
        rows.push({
          itemId,
          suffixId,
          auctions: g.auctions,
          quantity: g.quantity,
          minUnitBuyout: g.prices.length ? g.prices.reduce((lo, p) => (p < lo ? p : lo)) : null,
          medianUnitBuyout: weightedMedian(g.prices, g.units),
          ...rankingPrices(g.prices),
        });
      }
    }
    rows.sort((a, b) => a.itemId - b.itemId || a.suffixId - b.suffixId);
    levels.sort((a, b) => a.itemId - b.itemId || a.suffixId - b.suffixId || a.unitPrice - b.unitPrice);
    this.groups.clear();
    return { rows, levels, ...this.stats };
  }
}

/** The third-cheapest and the middle auction's unit price, or nulls below the minimum (ADR-006). */
export function rankingPrices(prices: readonly number[]): { thirdUnitBuyout: number | null; middleUnitBuyout: number | null } {
  if (prices.length < RANKING.minAuctions) return { thirdUnitBuyout: null, middleUnitBuyout: null };
  const sorted = Float64Array.from(prices).sort();
  return { thirdUnitBuyout: sorted[RANKING.nthCheapest - 1]!, middleUnitBuyout: sorted[Math.ceil(sorted.length / 2) - 1]! };
}

/** The price of the middle unit (the lower one for an even count). */
export function weightedMedian(prices: readonly number[], units: readonly number[]): number | null {
  if (prices.length === 0) return null;
  const order = prices.map((_, i) => i).sort((a, b) => prices[a]! - prices[b]!);
  const total = units.reduce((sum, u) => sum + u, 0);
  const middle = Math.ceil(total / 2);
  let seen = 0;
  for (const i of order) {
    seen += units[i]!;
    if (seen >= middle) return prices[i]!;
  }
  return prices[order[order.length - 1]!]!;
}
