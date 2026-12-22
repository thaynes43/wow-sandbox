import { sql, type SQL } from "drizzle-orm";
import type { Database } from "@wow/db";
import { RANKING } from "./browse/ranking.js";
import { PRICE_LEVEL_LIMITS } from "./price-levels.js";

// The usual price: the one place that says what an item normally asks. Deals
// measure a bargain against it (ADR-010), and the gold planner holds a price
// spike down with it (ADR-009).
//
//   The median, over the last two weeks, of what the cheapest listing asked
//   each day.
//
// A day is 24 hours back from the market's newest prices, so today's 24 hourly
// snapshots weigh as much as last week's one. A price counts when five auctions
// or more stood behind it: with fewer, one seller's wish is all there is. The
// newest prices themselves never count, since they are what gets judged.
//
// Two sources fill the days: Blizzard's snapshots, through their live view, and
// complete uploaded scans, which reach further back than the feed. Both saw the
// same auction house. Made-up sample data is never history. The result is
// Blizzard's data as soon as one of its prices is, so whoever stores it lets it
// expire with the oldest of them (`expires_at`).

export const USUAL_PRICE = {
  /** How far back it looks: long enough to outlast one seller's week, short enough to follow the market. */
  days: 14,
  /** Auctions behind a price for it to count, as for every ranking (ADR-006). */
  minAuctions: RANKING.minAuctions,
} as const;

export interface UsualPrice {
  itemId: number;
  suffixId: number;
  /** Copper per unit. */
  unitPrice: number;
  /** Days it rests on. */
  days: number;
  /** The price of the latest of those days. */
  latest: number;
}

/** When the market's newest prices are from: the newest snapshot or scan, else now. */
const newestPrices = (marketId: number): SQL => sql`coalesce(greatest(
    (SELECT max(b.fetched_at) FROM auctions.live_api_snapshots b WHERE b.market_id = ${marketId}),
    (SELECT max(s.scanned_at) FROM auctions.scans s WHERE s.market_id = ${marketId} AND s.source = 'upload')), now())`;

/**
 * The usual prices of one market as SQL, for everything in it or for some
 * items. One row per variant that has one: item_id, suffix_id, usual, days,
 * latest, expires_at.
 */
export function usualPrices({ marketId, itemIds }: { marketId: number; itemIds?: readonly number[] }): SQL {
  const counts = (seenAt: SQL): SQL => sql`p.market_id = ${marketId} ${itemIds ? sql`AND p.item_id IN ${[...itemIds]}` : sql``}
           AND p.auctions >= ${USUAL_PRICE.minAuctions} AND p.min_unit_buyout IS NOT NULL
           AND ${seenAt} < newest.at AND ${seenAt} > newest.at - make_interval(days => ${USUAL_PRICE.days})`;
  const day = (seenAt: SQL): SQL => sql`floor(extract(epoch FROM newest.at - ${seenAt}) / 86400)::int AS day`;
  return sql`
    SELECT item_id, suffix_id, percentile_disc(0.5) WITHIN GROUP (ORDER BY low) AS usual, count(*)::int AS days,
           (array_agg(low ORDER BY day))[1] AS latest, min(expires_at) AS expires_at
      FROM (
        SELECT item_id, suffix_id, day, percentile_disc(0.5) WITHIN GROUP (ORDER BY low) AS low, min(expires_at) AS expires_at
          FROM (
            SELECT p.item_id, p.suffix_id, p.min_unit_buyout AS low, p.expires_at, ${day(sql`p.fetched_at`)}
              FROM (SELECT ${newestPrices(marketId)} AS at) newest, auctions.live_api_item_prices p
             WHERE ${counts(sql`p.fetched_at`)}
            UNION ALL
            SELECT p.item_id, p.suffix_id, p.min_unit_buyout, NULL, ${day(sql`p.scanned_at`)}
              FROM (SELECT ${newestPrices(marketId)} AS at) newest, auctions.scan_item_summaries p
              JOIN auctions.scans c ON c.id = p.scan_id AND c.complete AND c.source = 'upload'
             WHERE ${counts(sql`p.scanned_at`)}
          ) prices
         GROUP BY item_id, suffix_id, day
      ) days
     GROUP BY item_id, suffix_id`;
}

export const toUsualPrice = (row: Record<string, unknown>): UsualPrice => ({
  itemId: Number(row.item_id),
  suffixId: Number(row.suffix_id),
  unitPrice: Number(row.usual),
  days: Number(row.days),
  latest: Number(row.latest),
});

/** The usual price of every variant of the given items in one market. At most 500 items a call; a variant without one is absent. */
export async function getUsualPrices(db: Pick<Database, "execute">, input: { marketId: number; itemIds: readonly number[] }): Promise<UsualPrice[]> {
  const itemIds = [...new Set(input.itemIds.filter((id) => Number.isSafeInteger(id) && id > 0 && id <= 2_147_483_647))].slice(0, PRICE_LEVEL_LIMITS.itemIds);
  if (itemIds.length === 0) return [];
  const result = await db.execute(usualPrices({ marketId: input.marketId, itemIds }));
  return result.rows.map(toUsualPrice);
}

/**
 * How many days of prices a market has within the window. No item can have
 * more, so this says how far a new market is from any usual price worth
 * trusting.
 */
export async function countPriceDays(db: Pick<Database, "execute">, marketId: number): Promise<number> {
  const day = (seenAt: SQL): SQL => sql`floor(extract(epoch FROM newest.at - ${seenAt}) / 86400)`;
  const inWindow = (seenAt: SQL): SQL => sql`${seenAt} < newest.at AND ${seenAt} > newest.at - make_interval(days => ${USUAL_PRICE.days})`;
  const result = await db.execute(sql`
    WITH newest AS (SELECT ${newestPrices(marketId)} AS at)
    SELECT count(*)::int AS days FROM (
      SELECT ${day(sql`b.fetched_at`)} FROM newest, auctions.live_api_snapshots b WHERE b.market_id = ${marketId} AND ${inWindow(sql`b.fetched_at`)}
      UNION
      SELECT ${day(sql`s.scanned_at`)} FROM newest, auctions.scans s
       WHERE s.market_id = ${marketId} AND s.complete AND s.source = 'upload' AND ${inWindow(sql`s.scanned_at`)}
    ) days`);
  return Number(result.rows[0]!.days);
}
