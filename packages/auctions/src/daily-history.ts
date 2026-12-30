import { sql } from "drizzle-orm";
import type { Database } from "@wow/db";
import { SNAPSHOT_DATA_AT } from "./queries.js";

/** One variant's final observed asking prices for a UTC calendar day, in copper per unit. */
export interface DailyItemPoint {
  day: string;
  at: string;
  min: number | null;
  median: number | null;
  quantity: number;
  auctions: number;
}

export interface DailyItemHistory {
  blizzard: DailyItemPoint[];
  scans: DailyItemPoint[];
  /** The scan series is made-up demonstration data, never mixed with uploads. */
  sample: boolean;
}

const integer = (value: number, min: number, max: number) => Number.isSafeInteger(value) && value >= min && value <= max;
const nullableNumber = (value: unknown): number | null => value === null || value === undefined ? null : Number(value);

/**
 * Calendar history, oldest first: today and 29 earlier UTC days for retained
 * Blizzard data, today and 364 earlier days for complete uploads. The caller
 * supplies the server's UTC date. Gaps stay gaps, including when a newer market
 * snapshot did not observe this variant. Bid-only observations still count.
 */
export async function getDailyItemHistory(
  db: Database,
  input: { marketId: number; itemId: number; suffixId: number; today: string },
): Promise<DailyItemHistory> {
  const empty = { blizzard: [], scans: [], sample: false };
  const date = new Date(`${input.today}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.today) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== input.today
    || !integer(input.marketId, 1, 32_767) || !integer(input.itemId, 1, 2_147_483_647)
    || !integer(input.suffixId, -2_147_483_648, 2_147_483_647)) return empty;

  // Select each day's observation before bounding the returned series. A raw
  // snapshot limit would let a busy day push earlier calendar days out. One
  // statement also keeps source selection consistent while uploads arrive.
  const result = await db.execute(sql`
    WITH bounds AS (SELECT ${input.today}::date AS today),
    api_observations AS (
      SELECT ${SNAPSHOT_DATA_AT} AS at, b.fetched_at, b.id,
             p.min_unit_buyout, p.median_unit_buyout, p.quantity, p.auctions
        FROM auctions.live_api_item_prices p
        JOIN auctions.live_api_snapshots b ON b.id = p.snapshot_id
       WHERE p.market_id = ${input.marketId} AND p.item_id = ${input.itemId} AND p.suffix_id = ${input.suffixId}
    ), api_days AS (
      SELECT DISTINCT ON ((at AT TIME ZONE 'UTC')::date)
             (at AT TIME ZONE 'UTC')::date AS day, at, min_unit_buyout, median_unit_buyout, quantity, auctions
        FROM api_observations, bounds
       WHERE at >= ((today - 29)::timestamp AT TIME ZONE 'UTC')
         AND at < ((today + 1)::timestamp AT TIME ZONE 'UTC')
       ORDER BY (at AT TIME ZONE 'UTC')::date, at DESC, fetched_at DESC, id DESC
    ), scan_source AS (
      -- Even a partial or older relevant upload suppresses demonstration data.
      SELECT CASE WHEN EXISTS (
        SELECT 1 FROM auctions.scan_item_summaries p JOIN auctions.scans s ON s.id = p.scan_id
         WHERE p.market_id = ${input.marketId} AND p.item_id = ${input.itemId} AND p.suffix_id = ${input.suffixId}
           AND s.source = 'upload'
      ) THEN 'upload' ELSE 'seed' END AS source
    ), scan_days AS (
      SELECT DISTINCT ON ((p.scanned_at AT TIME ZONE 'UTC')::date)
             (p.scanned_at AT TIME ZONE 'UTC')::date AS day, p.scanned_at AS at,
             p.min_unit_buyout, p.median_unit_buyout, p.quantity, p.auctions, s.source
        FROM auctions.scan_item_summaries p
        JOIN auctions.scans s ON s.id = p.scan_id AND s.complete
        CROSS JOIN bounds CROSS JOIN scan_source chosen
       WHERE p.market_id = ${input.marketId} AND p.item_id = ${input.itemId} AND p.suffix_id = ${input.suffixId}
         AND s.source = chosen.source
         AND p.scanned_at >= ((today - 364)::timestamp AT TIME ZONE 'UTC')
         AND p.scanned_at < ((today + 1)::timestamp AT TIME ZONE 'UTC')
       ORDER BY (p.scanned_at AT TIME ZONE 'UTC')::date, p.scanned_at DESC, s.id DESC
    )
    SELECT 'blizzard' AS source, to_char(day, 'YYYY-MM-DD') AS day, at,
           min_unit_buyout, median_unit_buyout, quantity, auctions FROM api_days
    UNION ALL
    SELECT source, to_char(day, 'YYYY-MM-DD'), at,
           min_unit_buyout, median_unit_buyout, quantity, auctions FROM scan_days
    ORDER BY day, at
    LIMIT 395`);

  const history: DailyItemHistory = { blizzard: [], scans: [], sample: false };
  for (const row of result.rows) {
    const point: DailyItemPoint = {
      day: String(row.day),
      at: new Date(row.at as string).toISOString(),
      min: nullableNumber(row.min_unit_buyout),
      median: nullableNumber(row.median_unit_buyout),
      quantity: Number(row.quantity),
      auctions: Number(row.auctions),
    };
    if (row.source === "blizzard") history.blizzard.push(point);
    else {
      history.scans.push(point);
      if (row.source === "seed") history.sample = true;
    }
  }
  return history;
}
