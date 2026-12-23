import type { Database } from "@wow/db";
import { costOfBuying, type PurchaseCost } from "./buying.js";
import type { NamedBy } from "./item-facts.js";
import { getItemNames, getSuffixNames } from "./item-names.js";
import { getLatestPriceLevels, getPriceLevelSource, PRICE_LEVEL_LIMITS, type ItemPriceLevels, type PriceLevel } from "./price-levels.js";
import { itemLabel, normalizeQuery, searchItems } from "./queries.js";

// What a shopping list costs now, and the stock at each price (ADR-014). The
// cost is costOfBuying's, over the levels every planner reads. A variant is
// never mixed with another, and never picked for the asker: a suffix decides
// what gear is worth. Too few listed is an answer, not an error.

export const QUOTE_LIMITS = {
  /** Lines per list. */
  items: 20,
  /** Units per line. */
  quantity: 1_000_000,
  /** Prices shown per item. The cost always counts all of them. */
  prices: 50,
  pricesDefault: 10,
  /** Variants offered to choose from. The busiest items have a little over 30 (ADR-006). */
  variants: 40,
  /** Items offered when a name fits none or several. */
  similar: 5,
} as const;

export interface QuoteRequest {
  /** An item id, or an item's whole name without a suffix. */
  item: number | string;
  /** Bonus id, 0 for none. Left out: the listed variant when there is only one. */
  suffixId?: number;
  quantity: number;
}

export interface QuotedItem {
  id: number;
  name: string;
  nameKnown: boolean;
  namedBy: NamedBy | null;
  quality: number | null;
}

export interface VariantOnOffer {
  suffixId: number;
  suffixName: string | null;
  listed: number;
  lowest: number;
}

export interface StockAtPrice extends PriceLevel {
  /** Units of the purchase bought at this price. */
  buy: number;
}

export interface Quote {
  /** Units with a buyout, of those read. */
  listed: number;
  /** For the units asked for, or for all listed when that is fewer. */
  cost: PurchaseCost;
  /** Units asked for beyond what is listed. */
  missing: number;
  /** Cheapest first, at most as many as asked to show. */
  prices: StockAtPrice[];
  /** What `prices` leaves out, null when it is everything. */
  notShown: { prices: number; listed: number; buy: number } | null;
  /** Only the cheapest price levels are read (ADR-003). True when there may be dearer ones. */
  moreMayBeListed: boolean;
}

export type QuoteLine = { quantity: number } & (
  | { status: "available" | "short"; item: QuotedItem; suffixId: number; suffixName: string | null; quote: Quote }
  /** Nothing with a buyout. `variants` are the item's others, when a variant was asked for. */
  | { status: "not_listed"; item: QuotedItem; suffixId: number | null; suffixName: string | null; variants: VariantOnOffer[] }
  | { status: "choose_variant"; item: QuotedItem; variants: VariantOnOffer[] }
  /** Several items have this name, or none does. */
  | { status: "choose_item" | "unknown_item"; asked: number | string; similar: QuotedItem[] }
);

export interface ShoppingQuote {
  source: ItemPriceLevels["source"];
  asOf: Date;
  /** In the order asked. The same thing asked for twice is one line, because it is one purchase. */
  lines: QuoteLine[];
  /** Copper for everything that could be priced. */
  total: number;
  /** False when a line is short or has no price. */
  complete: boolean;
}

/** Null when nothing is listed or nothing is asked for. `levels` must be cheapest first. */
export function quotePurchase(levels: readonly PriceLevel[], quantity: number, show: number = QUOTE_LIMITS.pricesDefault): Quote | null {
  const listed = levels.reduce((sum, level) => sum + level.quantity, 0);
  const cost = costOfBuying(levels, Math.min(quantity, listed));
  if (!cost) return null;
  let left = cost.units;
  const stock = levels.map((level): StockAtPrice => {
    const buy = Math.min(left, level.quantity);
    left -= buy;
    return { ...level, buy };
  });
  const prices = stock.slice(0, show);
  const rest = stock.slice(show);
  const sum = (key: "quantity" | "buy") => rest.reduce((n, s) => n + s[key], 0);
  return {
    listed,
    cost,
    missing: quantity - cost.units,
    prices,
    notShown: rest.length > 0 ? { prices: rest.length, listed: sum("quantity"), buy: sum("buy") } : null,
    moreMayBeListed: levels.length >= PRICE_LEVEL_LIMITS.levelsPerVariant,
  };
}

type Resolved = { itemId: number } | { status: "choose_item" | "unknown_item"; similar: QuotedItem[] };

/** The one item with exactly this name, by the site's own search. */
async function findByName(db: Database, marketId: number, name: string): Promise<Resolved> {
  const wanted = normalizeQuery(name).toLowerCase();
  if (/^\d{1,9}$/.test(wanted)) return { itemId: Number(wanted) };
  const hits = await searchItems(db, { query: name, marketId, limit: QUOTE_LIMITS.similar * 2 });
  const exact = hits.filter((hit) => hit.nameKnown && hit.name.toLowerCase() === wanted);
  if (exact.length === 1) return { itemId: exact[0]!.id };
  const similar = (exact.length > 0 ? exact : hits.slice(0, QUOTE_LIMITS.similar)).map(({ id, name, nameKnown, namedBy, quality }) => ({ id, name, nameKnown, namedBy, quality }));
  return { status: exact.length > 0 ? "choose_item" : "unknown_item", similar };
}

/**
 * Prices a list in one market, from the newest price levels. Null when the
 * market has none. The caller keeps the list within QUOTE_LIMITS.items.
 */
export async function quoteShoppingList(
  db: Database,
  input: { marketId: number; items: readonly QuoteRequest[]; show?: number },
): Promise<ShoppingQuote | null> {
  const { marketId, items, show } = input;
  if (items.length > QUOTE_LIMITS.items) throw new RangeError(`at most ${QUOTE_LIMITS.items} items at once`);
  const resolved = await Promise.all(items.map(({ item }) => (typeof item === "number" ? { itemId: item } : findByName(db, marketId, item))));
  const itemIds = resolved.flatMap((r) => ("itemId" in r ? [r.itemId] : []));

  // One moment for both, so a feed run in between cannot change the source.
  const [source, levels] = await db.transaction(
    async (tx) => [await getPriceLevelSource(tx, marketId), await getLatestPriceLevels(tx, { marketId, itemIds })] as const,
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
  if (!source) return null;
  const [names, suffixes] = await Promise.all([
    getItemNames(db, itemIds),
    getSuffixNames(db, [...levels.map((l) => l.suffixId), ...items.flatMap((i) => i.suffixId ?? [])]),
  ]);

  // The same thing asked for twice is one purchase: priced apart, both would
  // count the cheapest units.
  const wanted = new Map<string, { request: QuoteRequest; found: Resolved; suffixId: number | null; quantity: number }>();
  items.forEach((request, i) => {
    const found = resolved[i]!;
    let suffixId = request.suffixId ?? null;
    let key = `name ${String(request.item).toLowerCase()}`;
    if ("itemId" in found) {
      const listed = levels.filter((l) => l.itemId === found.itemId);
      if (suffixId === null && listed.length === 1) suffixId = listed[0]!.suffixId;
      key = `${found.itemId} ${suffixId}`;
    }
    const same = wanted.get(key);
    if (same) same.quantity += request.quantity;
    else wanted.set(key, { request, found, suffixId, quantity: request.quantity });
  });

  const lines = [...wanted.values()].map(({ request, found, suffixId, quantity }): QuoteLine => {
    if (!("itemId" in found)) return { ...found, asked: request.item, quantity };
    const known = names.get(found.itemId);
    const listed = levels.filter((l) => l.itemId === found.itemId);
    if (!known && listed.length === 0) return { status: "unknown_item", asked: request.item, quantity, similar: [] };
    const item: QuotedItem = {
      id: found.itemId,
      name: known?.name ?? itemLabel(found.itemId),
      nameKnown: known !== undefined,
      namedBy: known?.namedBy ?? null,
      quality: known?.quality ?? null,
    };
    const suffixName = suffixId === null ? null : (suffixes.get(suffixId) ?? null);
    const variant = listed.find((l) => l.suffixId === suffixId);
    const quote = variant ? quotePurchase(variant.levels, quantity, show) : null;
    if (suffixId !== null && quote) return { status: quote.missing > 0 ? "short" : "available", item, quantity, suffixId, suffixName, quote };
    const variants = listed.map((l) => ({
      suffixId: l.suffixId,
      suffixName: suffixes.get(l.suffixId) ?? null,
      listed: l.levels.reduce((sum, level) => sum + level.quantity, 0),
      lowest: l.levels[0]!.unitPrice,
    }));
    if (suffixId === null && variants.length > 0) return { status: "choose_variant", item, quantity, variants };
    return { status: "not_listed", item, quantity, suffixId, suffixName, variants };
  });
  return {
    ...source,
    lines,
    total: lines.reduce((sum, line) => sum + ("quote" in line ? line.quote.cost.total : 0), 0),
    complete: lines.every((line) => line.status === "available"),
  };
}
