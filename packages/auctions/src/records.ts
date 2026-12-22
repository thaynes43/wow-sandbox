import { sql } from "drizzle-orm";
import type { Database } from "@wow/db";

// All-time low and high of an item variant in one market (ADR-008).
//
// They come from uploaded, complete scans only: never from Blizzard's data,
// sample data or a partial scan. The rule, so that one absurd listing sets no
// record: a scan's lowest price counts when a second auction backs it up. That
// is the next auction in the same scan asking at most double, or, when the
// item had a single auction, a scan more than two days away whose lowest price
// was within double or half. An auction runs for at most two days, so that one
// is a different auction.

export interface PriceRecord {
  copper: number;
  at: Date;
}

export interface ItemRecords {
  low: PriceRecord | null;
  high: PriceRecord | null;
  /** Complete uploaded scans that had a buyout for the variant. */
  scans: number;
  /** The first of them. */
  since: Date;
}

/** Null when no complete uploaded scan has a price for the variant. */
export async function getItemRecords(
  db: Database,
  input: { itemId: number; suffixId: number; marketId: number },
): Promise<ItemRecords | null> {
  if (![input.itemId, input.marketId].every((n) => Number.isSafeInteger(n) && n > 0 && n <= 2_147_483_647)) return null;
  if (!Number.isSafeInteger(input.suffixId) || Math.abs(input.suffixId) > 2_147_483_647) return null;
  const result = await db.execute(sql`
    WITH seen AS MATERIALIZED (
      SELECT s.scanned_at, coalesce(s.seen_at, s.scanned_at) AS at, s.min_unit_buyout AS price, s.second_unit_buyout AS second
        FROM auctions.scan_item_summaries s
        JOIN auctions.scans c ON c.id = s.scan_id AND c.complete AND c.source = 'upload'
       WHERE s.market_id = ${input.marketId} AND s.item_id = ${input.itemId} AND s.suffix_id = ${input.suffixId}
         AND s.min_unit_buyout IS NOT NULL
    ), backed AS (
      SELECT x.at, x.price FROM seen x
       WHERE x.second <= x.price * 2
          OR (x.second IS NULL AND EXISTS (
                SELECT 1 FROM seen y
                 WHERE (y.scanned_at > x.scanned_at + interval '2 days' OR y.scanned_at < x.scanned_at - interval '2 days')
                   AND y.price <= x.price * 2 AND x.price <= y.price * 2))
    )
    SELECT (SELECT count(*)::int FROM seen) AS scans, (SELECT min(scanned_at) FROM seen) AS since,
           low.price AS low, low.at AS low_at, high.price AS high, high.at AS high_at
      FROM (SELECT 1) one
      LEFT JOIN LATERAL (SELECT price, at FROM backed ORDER BY price, at LIMIT 1) low ON true
      LEFT JOIN LATERAL (SELECT price, at FROM backed ORDER BY price DESC, at LIMIT 1) high ON true`);
  const row = result.rows[0]!;
  const scans = Number(row.scans);
  if (scans === 0) return null;
  const record = (price: unknown, at: unknown): PriceRecord | null =>
    price === null || price === undefined ? null : { copper: Number(price), at: new Date(at as string) };
  return { low: record(row.low, row.low_at), high: record(row.high, row.high_at), scans, since: new Date(row.since as string) };
}
