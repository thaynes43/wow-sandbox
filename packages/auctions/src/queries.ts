import { sql } from "drizzle-orm";
import type { Database } from "@wow/db";
import { marketLabel } from "./markets.js";

// Read model for the auction pages and MCP tools. Every result is bounded: the
// limits below are hard caps, and callers asking for more get the cap.
// All prices are asking prices from scans, in copper. None are sales.

export const LIMITS = {
  queryLength: 64,
  searchDefault: 20,
  searchMax: 50,
  historyDaysDefault: 30,
  historyDaysMax: 365,
  historyPointsDefault: 200,
  historyPointsMax: 500,
  latestScanMax: 200,
} as const;

export interface MarketSummary {
  id: number;
  slug: string;
  region: string;
  ruleset: string;
  faction: "alliance" | "horde";
  label: string;
  latestScanAt: Date | null;
  latestScanSource: "upload" | "seed" | null;
}

export interface ItemHit {
  id: number;
  name: string;
  quality: number | null;
  variantCount: number;
  /** Lowest per-unit buyout across variants in the latest scan that listed the item. */
  lowestUnitBuyout: number | null;
  lastSeenAt: Date | null;
}

export interface ItemDetail {
  id: number;
  name: string;
  quality: number | null;
  variants: { suffixId: number; suffixName: string | null }[];
}

export interface VariantPrice {
  suffixId: number;
  suffixName: string | null;
  scannedAt: Date;
  source: "upload" | "seed";
  auctions: number;
  quantity: number;
  minUnitBuyout: number | null;
  medianUnitBuyout: number | null;
  minUnitBid: number | null;
}

export interface HistoryPoint {
  scannedAt: Date;
  auctions: number;
  quantity: number;
  minUnitBuyout: number | null;
  medianUnitBuyout: number | null;
}

export interface History {
  points: HistoryPoint[];
  /** True when the window held more scans than the point limit; the newest are kept. */
  truncated: boolean;
  days: number;
  /** Lowest and highest minimum buyout among the returned points. Not all-time records. */
  range: { lowest: { copper: number; at: Date } | null; highest: { copper: number; at: Date } | null };
}

export interface LatestScanRow {
  itemId: number;
  name: string;
  quality: number | null;
  suffixId: number;
  suffixName: string | null;
  auctions: number;
  quantity: number;
  minUnitBuyout: number | null;
  medianUnitBuyout: number | null;
}

export interface LatestScan {
  scannedAt: Date;
  source: "upload" | "seed";
  rows: LatestScanRow[];
  truncated: boolean;
}

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

const num = (value: unknown): number => Number(value);
const numOrNull = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value));
const dateOrNull = (value: unknown): Date | null => (value ? new Date(value as string) : null);

function toMarket(row: Record<string, unknown>): MarketSummary {
  const market = {
    id: num(row.id),
    slug: String(row.slug),
    region: String(row.region),
    ruleset: String(row.ruleset),
    faction: row.faction as "alliance" | "horde",
  };
  return {
    ...market,
    label: marketLabel(market),
    latestScanAt: dateOrNull(row.latest_scan_at),
    latestScanSource: (row.latest_scan_source as "upload" | "seed" | null) ?? null,
  };
}

const MARKET_SELECT = sql`
  SELECT m.id, m.slug, m.region, m.ruleset, m.faction,
         latest.scanned_at AS latest_scan_at, latest.source AS latest_scan_source
    FROM auctions.markets m
    LEFT JOIN LATERAL (
      SELECT s.scanned_at, s.source FROM auctions.scans s
       WHERE s.market_id = m.id ORDER BY s.scanned_at DESC LIMIT 1
    ) latest ON true`;

export async function listMarkets(db: Database): Promise<MarketSummary[]> {
  const result = await db.execute(sql`${MARKET_SELECT} ORDER BY m.region, m.ruleset, m.faction LIMIT 100`);
  return result.rows.map(toMarket);
}

export async function findMarket(db: Database, slug: string): Promise<MarketSummary | null> {
  if (!/^[a-z0-9-]{1,64}$/.test(slug)) return null;
  const result = await db.execute(sql`${MARKET_SELECT} WHERE m.slug = ${slug}`);
  const row = result.rows[0];
  return row ? toMarket(row) : null;
}

/** Normalise a search string: trimmed, collapsed, at most LIMITS.queryLength characters. */
export function normalizeQuery(query: string): string {
  return query.replace(/\s+/g, " ").trim().slice(0, LIMITS.queryLength);
}

export async function searchItems(
  db: Database,
  input: { query: string; marketId: number; limit?: number },
): Promise<ItemHit[]> {
  const query = normalizeQuery(input.query);
  if (!query) return [];
  const limit = clampInt(input.limit, LIMITS.searchDefault, 1, LIMITS.searchMax);
  const pattern = `%${query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const idMatch = /^\d{1,9}$/.test(query) ? Number(query) : -1;

  const result = await db.execute(sql`
    SELECT i.id, i.name, i.quality,
           (SELECT count(*) FROM auctions.item_variants v WHERE v.item_id = i.id)::int AS variant_count,
           latest.lowest, latest.scanned_at
      FROM auctions.items i
      LEFT JOIN LATERAL (
        SELECT s.scanned_at, min(s.min_unit_buyout) AS lowest
          FROM auctions.scan_item_summaries s
         WHERE s.market_id = ${input.marketId} AND s.item_id = i.id
           AND s.scanned_at = (
             SELECT max(x.scanned_at) FROM auctions.scan_item_summaries x
              WHERE x.market_id = ${input.marketId} AND x.item_id = i.id)
         GROUP BY s.scanned_at
      ) latest ON true
     WHERE i.id = ${idMatch} OR i.name ILIKE ${pattern}
     ORDER BY (i.id = ${idMatch}) DESC,
              (lower(i.name) LIKE lower(${query.replace(/[\\%_]/g, (c) => `\\${c}`) + "%"})) DESC,
              similarity(i.name, ${query}) DESC,
              i.name
     LIMIT ${limit}`);

  return result.rows.map((row) => ({
    id: num(row.id),
    name: String(row.name),
    quality: numOrNull(row.quality),
    variantCount: num(row.variant_count),
    lowestUnitBuyout: numOrNull(row.lowest),
    lastSeenAt: dateOrNull(row.scanned_at),
  }));
}

export async function getItem(db: Database, itemId: number): Promise<ItemDetail | null> {
  if (!Number.isSafeInteger(itemId) || itemId <= 0 || itemId > 2_147_483_647) return null;
  const result = await db.execute(sql`
    SELECT i.id, i.name, i.quality,
           coalesce(json_agg(json_build_object('suffixId', v.suffix_id, 'suffixName', v.suffix_name)
                             ORDER BY v.suffix_id) FILTER (WHERE v.item_id IS NOT NULL), '[]') AS variants
      FROM auctions.items i
      LEFT JOIN auctions.item_variants v ON v.item_id = i.id
     WHERE i.id = ${itemId}
     GROUP BY i.id`);
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: num(row.id),
    name: String(row.name),
    quality: numOrNull(row.quality),
    variants: (row.variants as { suffixId: number; suffixName: string | null }[]).slice(0, 100),
  };
}

/** The latest scan result for each variant of an item in one market. */
export async function getItemPrices(
  db: Database,
  input: { itemId: number; marketId: number },
): Promise<VariantPrice[]> {
  const result = await db.execute(sql`
    SELECT DISTINCT ON (s.suffix_id)
           s.suffix_id, v.suffix_name, s.scanned_at, sc.source, s.auctions, s.quantity,
           s.min_unit_buyout, s.median_unit_buyout, s.min_unit_bid
      FROM auctions.scan_item_summaries s
      JOIN auctions.scans sc ON sc.id = s.scan_id
      JOIN auctions.item_variants v ON v.item_id = s.item_id AND v.suffix_id = s.suffix_id
     WHERE s.market_id = ${input.marketId} AND s.item_id = ${input.itemId}
     ORDER BY s.suffix_id, s.scanned_at DESC
     LIMIT 100`);
  return result.rows.map((row) => ({
    suffixId: num(row.suffix_id),
    suffixName: (row.suffix_name as string | null) ?? null,
    scannedAt: new Date(row.scanned_at as string),
    source: row.source as "upload" | "seed",
    auctions: num(row.auctions),
    quantity: num(row.quantity),
    minUnitBuyout: numOrNull(row.min_unit_buyout),
    medianUnitBuyout: numOrNull(row.median_unit_buyout),
    minUnitBid: numOrNull(row.min_unit_bid),
  }));
}

export async function getItemHistory(
  db: Database,
  input: { itemId: number; suffixId: number; marketId: number; days?: number; limit?: number },
): Promise<History> {
  const days = clampInt(input.days, LIMITS.historyDaysDefault, 1, LIMITS.historyDaysMax);
  const limit = clampInt(input.limit, LIMITS.historyPointsDefault, 1, LIMITS.historyPointsMax);
  const result = await db.execute(sql`
    SELECT s.scanned_at, s.auctions, s.quantity, s.min_unit_buyout, s.median_unit_buyout
      FROM auctions.scan_item_summaries s
     WHERE s.market_id = ${input.marketId} AND s.item_id = ${input.itemId} AND s.suffix_id = ${input.suffixId}
       AND s.scanned_at >= now() - make_interval(days => ${days})
     ORDER BY s.scanned_at DESC
     LIMIT ${limit + 1}`);
  const truncated = result.rows.length > limit;
  const points: HistoryPoint[] = result.rows
    .slice(0, limit)
    .reverse()
    .map((row) => ({
      scannedAt: new Date(row.scanned_at as string),
      auctions: num(row.auctions),
      quantity: num(row.quantity),
      minUnitBuyout: numOrNull(row.min_unit_buyout),
      medianUnitBuyout: numOrNull(row.median_unit_buyout),
    }));

  let lowest: History["range"]["lowest"] = null;
  let highest: History["range"]["highest"] = null;
  for (const point of points) {
    if (point.minUnitBuyout === null) continue;
    if (!lowest || point.minUnitBuyout < lowest.copper) lowest = { copper: point.minUnitBuyout, at: point.scannedAt };
    if (!highest || point.minUnitBuyout > highest.copper) highest = { copper: point.minUnitBuyout, at: point.scannedAt };
  }
  return { points, truncated, days, range: { lowest, highest } };
}

/** Everything the market's latest scan saw, by item name. */
export async function getLatestScan(
  db: Database,
  input: { marketId: number; limit?: number },
): Promise<LatestScan | null> {
  const limit = clampInt(input.limit, LIMITS.latestScanMax, 1, LIMITS.latestScanMax);
  const scan = await db.execute(sql`
    SELECT id, scanned_at, source FROM auctions.scans
     WHERE market_id = ${input.marketId} ORDER BY scanned_at DESC LIMIT 1`);
  const head = scan.rows[0];
  if (!head) return null;
  const result = await db.execute(sql`
    SELECT s.item_id, i.name, i.quality, s.suffix_id, v.suffix_name, s.auctions, s.quantity,
           s.min_unit_buyout, s.median_unit_buyout
      FROM auctions.scan_item_summaries s
      JOIN auctions.items i ON i.id = s.item_id
      JOIN auctions.item_variants v ON v.item_id = s.item_id AND v.suffix_id = s.suffix_id
     WHERE s.scan_id = ${num(head.id)}
     ORDER BY i.name, s.suffix_id
     LIMIT ${limit + 1}`);
  return {
    scannedAt: new Date(head.scanned_at as string),
    source: head.source as "upload" | "seed",
    truncated: result.rows.length > limit,
    rows: result.rows.slice(0, limit).map((row) => ({
      itemId: num(row.item_id),
      name: String(row.name),
      quality: numOrNull(row.quality),
      suffixId: num(row.suffix_id),
      suffixName: (row.suffix_name as string | null) ?? null,
      auctions: num(row.auctions),
      quantity: num(row.quantity),
      minUnitBuyout: numOrNull(row.min_unit_buyout),
      medianUnitBuyout: numOrNull(row.median_unit_buyout),
    })),
  };
}

/** Deletes Blizzard API data past its expiry (ADR-001). */
export async function purgeExpiredApiData(db: Database): Promise<{ snapshots: number; itemPrices: number }> {
  const result = await db.execute(sql`SELECT snapshots, item_prices FROM auctions.purge_expired_api_data()`);
  const row = result.rows[0] ?? {};
  return { snapshots: num(row.snapshots ?? 0), itemPrices: num(row.item_prices ?? 0) };
}
