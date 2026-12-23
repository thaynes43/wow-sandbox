import { sql, type SQL } from "drizzle-orm";
import type { Database } from "@wow/db";
import { ITEM_FACTS, pageOfItems, toItemFacts, type BrowseFilters, type BrowseResult, type ItemFacts } from "../browse/query.js";
import { joinItemFacts } from "../item-facts.js";
import type { DealKind } from "./rule.js";

// The deals in a market's newest Blizzard data (ADR-010), one row per item
// variant, with the auction browser's filters and paging. Read through the
// live views, bounded like the browser.

export const DEAL_SORTS = ["gain", "off", "price", "cost", "name"] as const;
export type DealSortKey = (typeof DEAL_SORTS)[number];
export interface DealSort {
  by: DealSortKey;
  descending: boolean;
}

/** priceMin and priceMax hold for every unit of a deal: none asks less, none asks more. */
export interface DealFilters extends Pick<BrowseFilters, "query" | "category" | "qualities" | "levelMin" | "levelMax" | "priceMin" | "priceMax"> {
  kind?: DealKind | null;
  /** What the whole lot gains, in copper. */
  gainMin?: number | null;
  /** What the whole lot costs, in copper. */
  costMax?: number | null;
}

/** A deal as stored. See `Deal` in rule.ts for the fields. */
export interface StoredDeal {
  suffixId: number;
  kind: DealKind;
  from: number;
  upTo: number;
  units: number;
  auctions: number;
  cost: number;
  worth: number;
  gain: number;
  off: number;
  /** The usual price, and how many days of prices it rests on; too few to count when `kind` is not "usual". */
  usual: number | null;
  days: number;
  /** What a vendor pays for one, where the lot costs less than that. */
  vendorPays: number | null;
}

export interface DealRow extends ItemFacts, StoredDeal {
  /** What the suffix is called: "of the Eagle". */
  suffixName: string | null;
}

export type DealResult = Omit<BrowseResult, "rows" | "comparison"> & { rows: DealRow[] };

export const DEAL_COLUMNS = sql.raw(
  ["suffix_id", "kind", "from_unit_price", "to_unit_price", "units", "auctions", "cost", "worth", "gain", "off_percent", "usual_unit_price", "usual_days", "vendor_unit_price"]
    .map((column) => `deal.${column}`)
    .join(", "),
);

const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

export const toStoredDeal = (row: Record<string, unknown>): StoredDeal => ({
  suffixId: Number(row.suffix_id),
  kind: row.kind as DealKind,
  from: Number(row.from_unit_price),
  upTo: Number(row.to_unit_price),
  units: Number(row.units),
  auctions: Number(row.auctions),
  cost: Number(row.cost),
  worth: Number(row.worth),
  gain: Number(row.gain),
  off: Number(row.off_percent),
  usual: numOrNull(row.usual_unit_price),
  days: Number(row.usual_days),
  vendorPays: numOrNull(row.vendor_unit_price),
});

const ORDERS: Record<DealSortKey, (direction: SQL) => SQL> = {
  gain: (d) => sql`gain ${d}`,
  off: (d) => sql`off_percent ${d}, gain DESC`,
  price: (d) => sql`from_unit_price ${d}, gain DESC`,
  cost: (d) => sql`cost ${d}, gain DESC`,
  name: (d) => sql`lower(name) ${d} NULLS LAST`,
};

const copper = (value: number): number => Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.trunc(value)));
const given = (value: number | null | undefined): value is number => typeof value === "number" && Number.isFinite(value);

/** One page of the market's deals, or null when it has no Blizzard data. */
export async function listDeals(
  db: Database,
  input: { marketId: number; filters?: DealFilters; sort: DealSort; page?: number; pageSize?: number },
): Promise<DealResult | null> {
  const { priceMax, kind, gainMin, costMax, ...filters } = input.filters ?? {};
  const result = await pageOfItems(db, {
    ...input,
    filters,
    also: [
      // The browser's own filter would check the cheapest unit, and a lot is never cut to fit.
      ...(given(priceMax) ? [sql`to_unit_price <= ${copper(priceMax)}`] : []),
      ...(kind ? [sql`kind = ${kind}`] : []),
      ...(given(gainMin) ? [sql`gain >= ${copper(gainMin)}`] : []),
      ...(given(costMax) ? [sql`cost <= ${copper(costMax)}`] : []),
    ],
    suffix: sql`suffix_id`,
    order: sql`${ORDERS[input.sort.by](input.sort.descending ? sql`DESC` : sql`ASC`)}, item_id, suffix_id`,
    // min_unit_buyout is the name the shared filter knows for the lowest price.
    listed: sql`
      SELECT t.item_id, ${ITEM_FACTS}, ${DEAL_COLUMNS}, deal.from_unit_price AS min_unit_buyout
        FROM auctions.live_api_deals deal CROSS JOIN LATERAL (SELECT deal.item_id) t ${joinItemFacts(sql`t.item_id`)}
       WHERE deal.snapshot_id = (SELECT id FROM head)`,
  });
  if (!result) return null;
  const { comparison: _, ...rest } = result;
  return {
    ...rest,
    rows: result.rows.map((row) => ({ ...toItemFacts(row), ...toStoredDeal(row), suffixName: (row.suffix_name as string | null) ?? null })),
  };
}

/** The deals in one item, best first. */
export async function getItemDeals(db: Database, input: { marketId: number; itemId: number }): Promise<StoredDeal[]> {
  const result = await db.execute(sql`
    SELECT ${DEAL_COLUMNS} FROM auctions.live_api_deals deal
     WHERE deal.item_id = ${input.itemId}
       AND deal.snapshot_id = (SELECT b.id FROM auctions.live_api_snapshots b WHERE b.market_id = ${input.marketId} ORDER BY b.fetched_at DESC, b.id DESC LIMIT 1)
     ORDER BY deal.gain DESC, deal.suffix_id LIMIT 100`);
  return result.rows.map(toStoredDeal);
}
