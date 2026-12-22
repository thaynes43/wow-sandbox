import { sql } from "drizzle-orm";
import type { Database } from "@wow/db";
import { PRICE_LEVEL_LIMITS, type ItemPriceLevels } from "./price-levels.js";

// What the cheapest listing of an item usually asks, so a gap in the listings
// (everything cheap just sold, one odd price left) is not taken for a price
// (ADR-009). Read-only and never stored: Blizzard's rows come through their
// live view, scans count only when they are complete.

/** How far back "usual" looks. */
export const USUAL_PRICE_DAYS = 7;

/**
 * The usual lowest unit buyout of each plain item in one market: the median of
 * each day's median, so 24 hourly snapshots of today weigh as much as last
 * week's one a day. `source` is the source of the prices it goes with, so
 * Blizzard's data and scans are never mixed. At most 500 items a call; items
 * without a price in the last days are absent.
 */
export async function getUsualPrices(
  db: Pick<Database, "execute">,
  input: { marketId: number; itemIds: number[]; source: ItemPriceLevels["source"] },
): Promise<Map<number, number>> {
  const ids = [...new Set(input.itemIds.filter((id) => Number.isSafeInteger(id) && id > 0 && id <= 2_147_483_647))].slice(0, PRICE_LEVEL_LIMITS.itemIds);
  if (ids.length === 0) return new Map();
  const since = sql`now() - make_interval(days => ${USUAL_PRICE_DAYS})`;
  const rows =
    input.source === "blizzard"
      ? sql`
        SELECT p.item_id, p.fetched_at AS at, p.min_unit_buyout AS price
          FROM auctions.live_api_item_prices p
         WHERE p.market_id = ${input.marketId} AND p.item_id IN ${ids} AND p.suffix_id = 0
           AND p.fetched_at > ${since} AND p.min_unit_buyout IS NOT NULL`
      : sql`
        SELECT s.item_id, s.scanned_at AS at, s.min_unit_buyout AS price
          FROM auctions.scan_item_summaries s
          JOIN auctions.scans c ON c.id = s.scan_id AND c.complete AND c.source = ${input.source}
         WHERE s.market_id = ${input.marketId} AND s.item_id IN ${ids} AND s.suffix_id = 0
           AND s.scanned_at > ${since} AND s.min_unit_buyout IS NOT NULL`;
  const result = await db.execute(sql`
    WITH seen AS (${rows}), days AS (
      SELECT item_id, percentile_disc(0.5) WITHIN GROUP (ORDER BY price) AS price
        FROM seen GROUP BY item_id, date_trunc('day', at)
    )
    SELECT item_id, percentile_disc(0.5) WITHIN GROUP (ORDER BY price) AS price FROM days GROUP BY item_id`);
  return new Map(result.rows.map((r) => [Number(r.item_id), Number(r.price)]));
}
