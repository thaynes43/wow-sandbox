import { sql } from "drizzle-orm";
import type { Database } from "@wow/db";
import { newestSnapshot, toComparison, type Comparison } from "./browse/comparison.js";
import { changePercent } from "./browse/ranking.js";
import { itemLabel, SNAPSHOT_DATA_AT } from "./queries.js";

// Read model for Blizzard's prices (ADR-003). Every query goes through the
// live_* views, so a row past its expiry is never served, and every result is
// bounded. These are asking prices in copper from Blizzard's API, not sales,
// and they never mix with uploaded scans.

export const BLIZZARD_LIMITS = {
  variantsMax: 100,
  historyDaysDefault: 30,
  historyDaysMax: 30,
  historyPointsDefault: 200,
  historyPointsMax: 500,
} as const;

export interface BlizzardSnapshot {
  id: number;
  /** When the feed fetched it. */
  fetchedAt: Date;
  /** Blizzard's own time for the data (Last-Modified). */
  dataAt: Date;
}

export interface BlizzardVariantPrice {
  suffixId: number;
  auctions: number;
  quantity: number;
  minUnitBuyout: number | null;
  medianUnitBuyout: number | null;
  /** Percent change of the third-cheapest auction since the compared snapshot (ADR-006). */
  change: number | null;
}

export interface BlizzardHistoryPoint {
  at: Date;
  auctions: number;
  quantity: number;
  minUnitBuyout: number | null;
  medianUnitBuyout: number | null;
}

export interface BlizzardHistory {
  points: BlizzardHistoryPoint[];
  truncated: boolean;
  days: number;
  range: { lowest: { copper: number; at: Date } | null; highest: { copper: number; at: Date } | null };
}

export interface ItemOverview {
  id: number;
  name: string;
  nameKnown: boolean;
  quality: number | null;
  /** Variants from uploads and from Blizzard's live data for the market, by suffix id. */
  variants: { suffixId: number; suffixName: string | null }[];
}

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

const num = (v: unknown) => Number(v);
const numOrNull = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const validItemId = (id: number) => Number.isSafeInteger(id) && id > 0 && id <= 2_147_483_647;

export async function getLatestBlizzardSnapshot(db: Database, marketId: number): Promise<BlizzardSnapshot | null> {
  const result = await db.execute(sql`
    SELECT b.id, b.fetched_at, ${SNAPSHOT_DATA_AT} AS data_at
      FROM auctions.live_api_snapshots b
     WHERE b.market_id = ${marketId}
     ORDER BY b.fetched_at DESC LIMIT 1`);
  const row = result.rows[0];
  if (!row) return null;
  return { id: num(row.id), fetchedAt: new Date(row.fetched_at as string), dataAt: new Date(row.data_at as string) };
}

/** Every variant of one item in the newest Blizzard data for a market. */
export async function getBlizzardItemPrices(
  db: Database,
  input: { itemId: number; marketId: number },
): Promise<{ snapshot: BlizzardSnapshot; comparison: Comparison | null; variants: BlizzardVariantPrice[] } | null> {
  if (!validItemId(input.itemId)) return null;
  // One statement, so the newest snapshot and the one it is compared with are
  // the same for every row even while the feed writes.
  const result = await db.execute(sql`
    WITH head AS MATERIALIZED (${newestSnapshot(input.marketId)})
    SELECT head.id, head.fetched_at, head.data_at, head.compared_at, p.*
      FROM head
      LEFT JOIN (
        SELECT now.suffix_id, now.auctions, now.quantity, now.min_unit_buyout, now.median_unit_buyout,
               now.third_unit_buyout AS third_now, was.third_unit_buyout AS third_before
          FROM auctions.live_api_item_prices now
          LEFT JOIN auctions.live_api_item_prices was
            ON was.snapshot_id = (SELECT compared_id FROM head) AND was.item_id = now.item_id AND was.suffix_id = now.suffix_id
         WHERE now.snapshot_id = (SELECT id FROM head) AND now.item_id = ${input.itemId}
         ORDER BY now.suffix_id
         LIMIT ${BLIZZARD_LIMITS.variantsMax}
      ) p ON true
     ORDER BY p.suffix_id`);
  const head = result.rows[0];
  if (!head) return null;
  const dataAt = new Date(head.data_at as string);
  return {
    snapshot: { id: num(head.id), fetchedAt: new Date(head.fetched_at as string), dataAt },
    comparison: toComparison(dataAt, head.compared_at),
    variants: result.rows
      .filter((row) => row.suffix_id !== null)
      .map((row) => ({
        suffixId: num(row.suffix_id),
        auctions: num(row.auctions),
        quantity: num(row.quantity),
        minUnitBuyout: numOrNull(row.min_unit_buyout),
        medianUnitBuyout: numOrNull(row.median_unit_buyout),
        change: changePercent(numOrNull(row.third_before), numOrNull(row.third_now)),
      })),
  };
}

/** One item variant's Blizzard prices over the last `days` (at most 30), oldest first. */
export async function getBlizzardItemHistory(
  db: Database,
  input: { itemId: number; suffixId: number; marketId: number; days?: number; limit?: number },
): Promise<BlizzardHistory> {
  const days = clampInt(input.days, BLIZZARD_LIMITS.historyDaysDefault, 1, BLIZZARD_LIMITS.historyDaysMax);
  const limit = clampInt(input.limit, BLIZZARD_LIMITS.historyPointsDefault, 1, BLIZZARD_LIMITS.historyPointsMax);
  const result = validItemId(input.itemId)
    ? await db.execute(sql`
        SELECT ${SNAPSHOT_DATA_AT} AS data_at, p.auctions, p.quantity, p.min_unit_buyout, p.median_unit_buyout
          FROM auctions.live_api_item_prices p
          JOIN auctions.live_api_snapshots b ON b.id = p.snapshot_id
         WHERE p.market_id = ${input.marketId} AND p.item_id = ${input.itemId} AND p.suffix_id = ${input.suffixId}
           AND p.fetched_at >= now() - make_interval(days => ${days})
         ORDER BY p.fetched_at DESC
         LIMIT ${limit + 1}`)
    : { rows: [] as Record<string, unknown>[] };
  const truncated = result.rows.length > limit;
  const points = result.rows
    .slice(0, limit)
    .reverse()
    .map((row) => ({
      at: new Date(row.data_at as string),
      auctions: num(row.auctions),
      quantity: num(row.quantity),
      minUnitBuyout: numOrNull(row.min_unit_buyout),
      medianUnitBuyout: numOrNull(row.median_unit_buyout),
    }));
  let lowest: BlizzardHistory["range"]["lowest"] = null;
  let highest: BlizzardHistory["range"]["highest"] = null;
  for (const p of points) {
    if (p.minUnitBuyout === null) continue;
    if (!lowest || p.minUnitBuyout < lowest.copper) lowest = { copper: p.minUnitBuyout, at: p.at };
    if (!highest || p.minUnitBuyout > highest.copper) highest = { copper: p.minUnitBuyout, at: p.at };
  }
  return { points, truncated, days, range: { lowest, highest } };
}

/**
 * An item as the pages and tools show it, from whichever source knows it:
 * the name from uploads (auctions.items) first, then Blizzard's live name,
 * else "Item <id>". Null when no source has ever seen the id.
 */
export async function getItemOverview(db: Database, itemId: number, marketId: number | null): Promise<ItemOverview | null> {
  if (!validItemId(itemId)) return null;
  const result = await db.execute(sql`
    SELECT coalesce(i.name, n.name) AS name, coalesce(i.quality, n.quality) AS quality,
           (i.id IS NOT NULL OR n.item_id IS NOT NULL
            OR EXISTS (SELECT 1 FROM auctions.item_variants v WHERE v.item_id = ${itemId})
            OR EXISTS (SELECT 1 FROM auctions.live_api_item_prices p WHERE p.item_id = ${itemId})) AS known
      FROM (SELECT ${itemId}::int AS id) q
      LEFT JOIN auctions.items i ON i.id = q.id
      LEFT JOIN auctions.live_api_item_names n ON n.item_id = q.id`);
  const row = result.rows[0]!;
  if (!row.known) return null;
  const variants = await db.execute(sql`
    SELECT v.suffix_id,
           -- A suffix has one name on every item, so another item's upload can name it.
           coalesce(max(v.suffix_name), (SELECT max(o.suffix_name) FROM auctions.item_variants o
                                          WHERE o.suffix_id = v.suffix_id AND o.suffix_name IS NOT NULL)) AS suffix_name
      FROM (
      SELECT suffix_id, suffix_name FROM auctions.item_variants WHERE item_id = ${itemId}
      UNION ALL
      SELECT DISTINCT suffix_id, NULL::text FROM auctions.live_api_item_prices
       WHERE market_id = ${marketId ?? -1} AND item_id = ${itemId}
    ) v
     GROUP BY v.suffix_id
     ORDER BY v.suffix_id
     LIMIT ${BLIZZARD_LIMITS.variantsMax}`);
  const name = (row.name as string | null) ?? null;
  return {
    id: itemId,
    name: name ?? itemLabel(itemId),
    nameKnown: name !== null,
    quality: numOrNull(row.quality),
    variants: variants.rows.map((v) => ({ suffixId: num(v.suffix_id), suffixName: (v.suffix_name as string | null) ?? null })),
  };
}
