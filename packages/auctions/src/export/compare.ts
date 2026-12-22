import { sql } from "drizzle-orm";
import type { Database } from "@wow/db";
import { SNAPSHOT_DATA_AT } from "../queries.js";
import type { ScanRow } from "./summarize-house.js";

// The safety net against a scan filed under the wrong market (ADR-008). A scan
// and a Blizzard snapshot of the same auction house, taken close together, name
// the same lowest price for most items; two different houses do for few. This
// reads Blizzard's live data to answer yes, no or cannot tell. Neither the
// numbers nor anything from Blizzard is stored or logged.

/** Only a snapshot this close to the scan is compared. */
export const COMPARE_WINDOW_MS = 3 * 60 * 60 * 1000;
/** Fewer items in common than this settles nothing. */
export const COMPARE_MIN_ITEMS = 200;
/** Within this factor of each other, two lowest prices count as the same. */
const SAME = 1.02;
/** Below this share of same prices, it is another house. */
export const COMPARE_MIN_SHARE = 0.4;

export type Verdict = "same" | "different" | "unknown";

export async function compareWithBlizzard(
  db: Pick<Database, "execute">,
  input: { marketSlug: string; scannedAt: Date; rows: readonly ScanRow[] },
): Promise<Verdict> {
  const near = await db.execute(sql`
    SELECT id FROM (
      SELECT b.id, abs(extract(epoch FROM ${SNAPSHOT_DATA_AT} - ${input.scannedAt}::timestamptz)) AS gap
        FROM auctions.live_api_snapshots b JOIN auctions.markets m ON m.id = b.market_id
       WHERE m.slug = ${input.marketSlug}
    ) x WHERE gap <= ${COMPARE_WINDOW_MS / 1000} ORDER BY gap LIMIT 1`);
  const snapshotId = near.rows[0]?.id;
  if (snapshotId === undefined) return "unknown";

  const priced = input.rows.filter((r) => r.minUnitBuyout !== null);
  const result = await db.execute(sql`
    SELECT count(*)::int AS compared,
           count(*) FILTER (WHERE greatest(p.min_unit_buyout, s.price) <= least(p.min_unit_buyout, s.price) * ${SAME}::numeric)::int AS same
      FROM unnest(${sql.param(priced.map((r) => r.itemId))}::int[], ${sql.param(priced.map((r) => r.suffixId))}::int[],
                  ${sql.param(priced.map((r) => r.minUnitBuyout))}::bigint[]) AS s (item_id, suffix_id, price)
      JOIN auctions.live_api_item_prices p
        ON p.snapshot_id = ${Number(snapshotId)} AND p.item_id = s.item_id AND p.suffix_id = s.suffix_id
     WHERE p.min_unit_buyout IS NOT NULL`);
  const compared = Number(result.rows[0]!.compared);
  const same = Number(result.rows[0]!.same);
  if (compared < COMPARE_MIN_ITEMS) {
    // A real scan of the house would share most of its items.
    return priced.length >= COMPARE_MIN_ITEMS * 5 ? "different" : "unknown";
  }
  return same / compared < COMPARE_MIN_SHARE ? "different" : "same";
}
