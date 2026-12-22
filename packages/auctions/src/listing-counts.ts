import { sql } from "drizzle-orm";
import type { Database } from "@wow/db";
import { PRICE_LEVEL_LIMITS } from "./price-levels.js";
import { SNAPSHOT_DATA_AT } from "./queries.js";

// How many separate auctions stand behind an item's price levels. A price level
// only says how many units are listed at a price; one seller can list 200 units
// in one auction. Picks its source by the same rule as getLatestPriceLevels; to
// be sure of the same snapshot, call both in one repeatable-read transaction.

export interface ListingCount {
  itemId: number;
  suffixId: number;
  auctions: number;
}

/** Auctions per item variant in the market's newest source with price levels, at most 500 items a call. */
export async function getLatestListingCounts(db: Pick<Database, "execute">, input: { marketId: number; itemIds: number[] }): Promise<ListingCount[]> {
  const ids = [...new Set(input.itemIds.filter((id) => Number.isSafeInteger(id) && id > 0 && id <= 2_147_483_647))].slice(0, PRICE_LEVEL_LIMITS.itemIds);
  if (ids.length === 0) return [];
  const result = await db.execute(sql`
    WITH pick AS (
      SELECT * FROM (
        (SELECT 'blizzard' AS source, b.id, ${SNAPSHOT_DATA_AT} AS as_of
           FROM auctions.live_api_snapshots b
          WHERE b.market_id = ${input.marketId}
            AND EXISTS (SELECT 1 FROM auctions.live_api_price_levels l WHERE l.snapshot_id = b.id)
          ORDER BY b.fetched_at DESC LIMIT 1)
        UNION ALL
        (SELECT 'scan', s.id, s.scanned_at
           FROM auctions.scans s
          WHERE s.market_id = ${input.marketId}
            AND EXISTS (SELECT 1 FROM auctions.scan_price_levels l WHERE l.scan_id = s.id)
          ORDER BY s.scanned_at DESC LIMIT 1)
      ) both_sources ORDER BY as_of DESC LIMIT 1
    )
    SELECT p.item_id, p.suffix_id, p.auctions
      FROM pick JOIN auctions.live_api_item_prices p ON pick.source = 'blizzard' AND p.snapshot_id = pick.id
     WHERE p.item_id IN ${ids}
    UNION ALL
    SELECT p.item_id, p.suffix_id, p.auctions
      FROM pick JOIN auctions.scan_item_summaries p ON pick.source = 'scan' AND p.scan_id = pick.id
     WHERE p.item_id IN ${ids}`);
  return result.rows.map((r) => ({ itemId: Number(r.item_id), suffixId: Number(r.suffix_id), auctions: Number(r.auctions) }));
}
