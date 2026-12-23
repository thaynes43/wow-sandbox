import { sql } from "drizzle-orm";
import type { Database } from "@wow/db";
import { SNAPSHOT_DATA_AT } from "./queries.js";

// Price levels: for each item variant, every distinct unit buyout in copper and
// the quantity listed at it, so a planner can price buying many units
// (ADR-003). Only the newest source of a market has levels: the newest
// Blizzard snapshot (API data, read through its live view) or the newest scan
// that has them (uploads; today only the made-up seed). The function picks
// whichever of the two is newer and labels every result with it.

export interface PriceLevel {
  /** Copper per unit. */
  unitPrice: number;
  quantity: number;
}

export interface ItemPriceLevels {
  itemId: number;
  suffixId: number;
  asOf: Date;
  source: "blizzard" | "upload" | "seed";
  /** Cheapest first. */
  levels: PriceLevel[];
}

export const PRICE_LEVEL_LIMITS = {
  /** Item ids per call; callers asking for more get the first this many distinct ids. */
  itemIds: 500,
  /** Levels per item variant, the cheapest kept. */
  levelsPerVariant: 500,
} as const;

/** `pick`: the newer of the market's newest Blizzard snapshot and newest scan with price levels. */
const pickNewest = (marketId: number) => sql`
    bliz AS (
      SELECT 'blizzard'::text AS source, b.id, ${SNAPSHOT_DATA_AT} AS as_of
        FROM auctions.live_api_snapshots b
       WHERE b.market_id = ${marketId}
         AND EXISTS (SELECT 1 FROM auctions.live_api_price_levels l WHERE l.snapshot_id = b.id)
       ORDER BY b.fetched_at DESC LIMIT 1
    ), scan AS (
      SELECT s.source, s.id, s.scanned_at AS as_of
        FROM auctions.scans s
       WHERE s.market_id = ${marketId}
         AND EXISTS (SELECT 1 FROM auctions.scan_price_levels l WHERE l.scan_id = s.id)
       ORDER BY s.scanned_at DESC LIMIT 1
    ), pick AS (
      SELECT * FROM (SELECT * FROM bliz UNION ALL SELECT * FROM scan) both_sources ORDER BY as_of DESC LIMIT 1
    )`;

/**
 * Whose price levels getLatestPriceLevels reads in this market and how old they
 * are, for a caller that has to say so when nothing it asked for is listed.
 * Null when the market has none. Call both in one repeatable-read transaction.
 */
export async function getPriceLevelSource(
  db: Pick<Database, "execute">,
  marketId: number,
): Promise<Pick<ItemPriceLevels, "source" | "asOf"> | null> {
  const result = await db.execute(sql`WITH ${pickNewest(marketId)} SELECT source, as_of FROM pick`);
  const row = result.rows[0];
  return row ? { source: row.source as ItemPriceLevels["source"], asOf: new Date(row.as_of as string) } : null;
}

/**
 * The newest price levels of the given items in one market. Items with nothing
 * listed are absent. One SQL statement, so a feed run replacing the levels
 * at the same moment is seen either before or after, never half.
 */
export async function getLatestPriceLevels(
  db: Pick<Database, "execute">,
  input: { marketId: number; itemIds: number[] },
): Promise<ItemPriceLevels[]> {
  const ids = [...new Set(input.itemIds.filter((id) => Number.isSafeInteger(id) && id > 0 && id <= 2_147_483_647))].slice(
    0,
    PRICE_LEVEL_LIMITS.itemIds,
  );
  if (ids.length === 0) return [];
  const result = await db.execute(sql`
    WITH ${pickNewest(input.marketId)}, levels AS (
      SELECT l.item_id, l.suffix_id, l.unit_price, l.quantity
        FROM pick JOIN auctions.live_api_price_levels l ON pick.source = 'blizzard' AND l.snapshot_id = pick.id
       WHERE l.item_id IN ${ids}
      UNION ALL
      SELECT l.item_id, l.suffix_id, l.unit_price, l.quantity
        FROM pick JOIN auctions.scan_price_levels l ON pick.source <> 'blizzard' AND l.scan_id = pick.id
       WHERE l.item_id IN ${ids}
    ), ranked AS (
      SELECT levels.*, row_number() OVER (PARTITION BY item_id, suffix_id ORDER BY unit_price) AS n FROM levels
    )
    SELECT pick.source, pick.as_of, r.item_id, r.suffix_id, r.unit_price, r.quantity
      FROM ranked r CROSS JOIN pick
     WHERE r.n <= ${PRICE_LEVEL_LIMITS.levelsPerVariant}
     ORDER BY r.item_id, r.suffix_id, r.unit_price`);

  const out: ItemPriceLevels[] = [];
  let current: ItemPriceLevels | undefined;
  for (const row of result.rows) {
    const itemId = Number(row.item_id);
    const suffixId = Number(row.suffix_id);
    if (!current || current.itemId !== itemId || current.suffixId !== suffixId) {
      current = {
        itemId,
        suffixId,
        asOf: new Date(row.as_of as string),
        source: row.source as ItemPriceLevels["source"],
        levels: [],
      };
      out.push(current);
    }
    current.levels.push({ unitPrice: Number(row.unit_price), quantity: Number(row.quantity) });
  }
  return out;
}
