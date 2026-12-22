import { sql, type SQL } from "drizzle-orm";
import type { Database } from "@wow/db";

// "Change since yesterday": which snapshot the newest one is compared with. The
// database picks it when the snapshot is written (migration 0006): the same
// auction house, nearest to 24 hours earlier, between 12 and 36. Readers show
// the real time between the two, and nothing when there is none.

export interface Comparison {
  dataAt: Date;
  /** Between the two data times, to the nearest hour. */
  hours: number;
}

const dataAt = (alias: string): SQL =>
  sql.raw(`coalesce(least(${alias}.auctions_modified_at, ${alias}.commodities_modified_at), ${alias}.fetched_at)`);

/** The newest live snapshot of a market and the one it is compared with. */
export const newestSnapshot = (marketId: number): SQL => sql`
  SELECT b.id, b.fetched_at, ${dataAt("b")} AS data_at, c.id AS compared_id, ${dataAt("c")} AS compared_at
    FROM auctions.live_api_snapshots b
    LEFT JOIN auctions.live_api_snapshots c ON c.id = b.compared_snapshot_id
   WHERE b.market_id = ${marketId}
   ORDER BY b.fetched_at DESC, b.id DESC LIMIT 1`;

export function toComparison(at: Date, comparedAt: unknown): Comparison | null {
  if (!comparedAt) return null;
  const then = new Date(comparedAt as string);
  return { dataAt: then, hours: Math.round((at.getTime() - then.getTime()) / 3_600_000) };
}

/** What the market's newest data is compared with, or null when nothing is about a day older. */
export async function getNewestComparison(db: Database, marketId: number): Promise<Comparison | null> {
  const result = await db.execute(newestSnapshot(marketId));
  const row = result.rows[0];
  return row ? toComparison(new Date(row.data_at as string), row.compared_at) : null;
}
