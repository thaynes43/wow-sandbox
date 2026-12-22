import { sql } from "drizzle-orm";
import type { Database } from "@wow/db";
import { itemFact, joinItemFacts, suffixName, type NamedBy } from "./item-facts.js";
import { marketLabel } from "./markets.js";

// Read model for the auction pages and MCP tools. Every result is bounded: the
// limits below are hard caps, and callers asking for more get the cap.
// All prices are asking prices in copper. None are sales. Scan prices come
// from uploads (permanent); Blizzard prices come from the API tables, read only
// through the live_* views (ADR-001, ADR-003).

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
  /** False when the latest scan is partial: newest prices only, not history (ADR-008). */
  latestScanComplete: boolean;
  /** Time of the newest live Blizzard data (Blizzard's Last-Modified). */
  latestBlizzardAt: Date | null;
}

/** What the site shows for an item nobody can name (ADR-011). */
export const itemLabel = (id: number) => `Item ${id}`;

/** A variant's label: its suffix name if we have one, else its bonus id. */
export function variantLabel(suffixId: number, suffixName: string | null): string {
  return suffixName ?? (suffixId === 0 ? "No bonus" : `Bonus ${suffixId}`);
}

export interface ItemHit {
  id: number;
  /** The item's name, or "Item <id>" when nobody knows it yet. */
  name: string;
  nameKnown: boolean;
  namedBy: NamedBy | null;
  quality: number | null;
  variantCount: number;
  /** Lowest per-unit buyout across variants in the latest scan that listed the item. */
  lowestUnitBuyout: number | null;
  lastSeenAt: Date | null;
  /** Lowest per-unit buyout across variants in the newest Blizzard data, if listed there. */
  blizzardLowestUnitBuyout: number | null;
  blizzardDataAt: Date | null;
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
  complete: boolean;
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
  nameKnown: boolean;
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
  complete: boolean;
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
    latestScanComplete: row.latest_scan_complete !== false,
    latestBlizzardAt: dateOrNull(row.latest_blizzard_at),
  };
}

/** Blizzard's time for a snapshot: the older Last-Modified of its two endpoints, else the fetch time. */
export const SNAPSHOT_DATA_AT = sql.raw(
  "coalesce(least(b.auctions_modified_at, b.commodities_modified_at), b.fetched_at)",
);

const MARKET_SELECT = sql`
  SELECT m.id, m.slug, m.region, m.ruleset, m.faction,
         latest.scanned_at AS latest_scan_at, latest.source AS latest_scan_source,
         latest.complete AS latest_scan_complete,
         blizzard.data_at AS latest_blizzard_at
    FROM auctions.markets m
    LEFT JOIN LATERAL (
      SELECT s.scanned_at, s.source, s.complete FROM auctions.scans s
       WHERE s.market_id = m.id ORDER BY s.scanned_at DESC LIMIT 1
    ) latest ON true
    LEFT JOIN LATERAL (
      SELECT ${SNAPSHOT_DATA_AT} AS data_at FROM auctions.live_api_snapshots b
       WHERE b.market_id = m.id ORDER BY b.fetched_at DESC LIMIT 1
    ) blizzard ON true`;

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
  const escaped = query.replace(/[\\%_]/g, (c) => `\\${c}`);
  const pattern = `%${escaped}%`;
  const idMatch = /^\d{1,9}$/.test(query) ? Number(query) : -1;

  // Any source may offer a candidate by name, but only the name the site shows
  // has to match (item-facts.ts). The game's list holds thousands of items
  // no player can get, so from there only those the site has met before count:
  // listed once, or looked up for a section. Any item is found by its id.
  const result = await db.execute(sql`
    WITH latest AS (
      SELECT b.id, ${SNAPSHOT_DATA_AT} AS data_at FROM auctions.live_api_snapshots b
       WHERE b.market_id = ${input.marketId} ORDER BY b.fetched_at DESC LIMIT 1
    ), candidates AS (
      SELECT i.id AS item_id FROM auctions.items i WHERE i.id = ${idMatch} OR i.name ILIKE ${pattern}
      UNION
      SELECT n.item_id FROM auctions.live_api_item_names n
       WHERE n.found AND (n.item_id = ${idMatch} OR n.name ILIKE ${pattern})
      UNION
      SELECT g.item_id FROM auctions.game_items g
       WHERE g.item_id = ${idMatch}
          OR (g.name ILIKE ${pattern}
              AND (EXISTS (SELECT 1 FROM auctions.live_api_item_names n WHERE n.item_id = g.item_id)
                   OR EXISTS (SELECT 1 FROM auctions.item_variants v WHERE v.item_id = g.item_id)
                   OR EXISTS (SELECT 1 FROM auctions.live_api_item_prices p JOIN latest ON p.snapshot_id = latest.id WHERE p.item_id = g.item_id)))
      UNION
      SELECT p.item_id FROM auctions.live_api_item_prices p JOIN latest ON p.snapshot_id = latest.id
       WHERE p.item_id = ${idMatch}
      UNION
      SELECT v.item_id FROM auctions.item_variants v WHERE v.item_id = ${idMatch}
    ), named AS (
      SELECT c.item_id, ${itemFact.name} AS name, ${itemFact.namedBy} AS named_by, ${itemFact.quality} AS quality
        FROM candidates c ${joinItemFacts(sql`c.item_id`)}
       WHERE c.item_id = ${idMatch} OR ${itemFact.name} ILIKE ${pattern}
    )
    SELECT x.item_id, x.name, x.named_by, x.quality,
           (SELECT count(*) FROM auctions.item_variants v WHERE v.item_id = x.item_id)::int AS variant_count,
           scan.lowest, scan.scanned_at, bliz.lowest AS blizzard_lowest, bliz.data_at AS blizzard_data_at
      FROM named x
      LEFT JOIN LATERAL (
        SELECT s.scanned_at, min(s.min_unit_buyout) AS lowest
          FROM auctions.scan_item_summaries s
         WHERE s.market_id = ${input.marketId} AND s.item_id = x.item_id
           AND s.scanned_at = (
             SELECT max(y.scanned_at) FROM auctions.scan_item_summaries y
              WHERE y.market_id = ${input.marketId} AND y.item_id = x.item_id)
         GROUP BY s.scanned_at
      ) scan ON true
      LEFT JOIN LATERAL (
        SELECT min(p.min_unit_buyout) AS lowest, max(latest.data_at) AS data_at
          FROM auctions.live_api_item_prices p JOIN latest ON p.snapshot_id = latest.id
         WHERE p.item_id = x.item_id
      ) bliz ON true
     ORDER BY (x.item_id = ${idMatch}) DESC,
              (lower(coalesce(x.name, '')) LIKE lower(${escaped + "%"})) DESC,
              similarity(coalesce(x.name, ''), ${query}) DESC,
              x.name NULLS LAST, x.item_id
     LIMIT ${limit}`);

  return result.rows.map((row) => {
    const id = num(row.item_id);
    const name = (row.name as string | null) ?? null;
    return {
      id,
      name: name ?? itemLabel(id),
      nameKnown: name !== null,
      namedBy: (row.named_by as NamedBy | null) ?? null,
      quality: numOrNull(row.quality),
      variantCount: num(row.variant_count),
      lowestUnitBuyout: numOrNull(row.lowest),
      lastSeenAt: dateOrNull(row.scanned_at),
      blizzardLowestUnitBuyout: numOrNull(row.blizzard_lowest),
      blizzardDataAt: row.blizzard_lowest === null ? null : dateOrNull(row.blizzard_data_at),
    };
  });
}

export async function getItem(db: Database, itemId: number): Promise<ItemDetail | null> {
  if (!Number.isSafeInteger(itemId) || itemId <= 0 || itemId > 2_147_483_647) return null;
  const result = await db.execute(sql`
    SELECT i.id, i.name, i.quality,
           coalesce(json_agg(json_build_object('suffixId', v.suffix_id, 'suffixName', ${suffixName(sql`v.suffix_id`)})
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
           s.suffix_id, ${suffixName(sql`s.suffix_id`)} AS suffix_name, s.scanned_at, sc.source, sc.complete, s.auctions, s.quantity,
           s.min_unit_buyout, s.median_unit_buyout, s.min_unit_bid
      FROM auctions.scan_item_summaries s
      JOIN auctions.scans sc ON sc.id = s.scan_id
     WHERE s.market_id = ${input.marketId} AND s.item_id = ${input.itemId}
     ORDER BY s.suffix_id, s.scanned_at DESC
     LIMIT 100`);
  return result.rows.map((row) => ({
    suffixId: num(row.suffix_id),
    suffixName: (row.suffix_name as string | null) ?? null,
    scannedAt: new Date(row.scanned_at as string),
    source: row.source as "upload" | "seed",
    complete: Boolean(row.complete),
    auctions: num(row.auctions),
    quantity: num(row.quantity),
    minUnitBuyout: numOrNull(row.min_unit_buyout),
    medianUnitBuyout: numOrNull(row.median_unit_buyout),
    minUnitBid: numOrNull(row.min_unit_bid),
  }));
}

/** Complete scans only: a partial one is newest prices, not history (ADR-008). */
export async function getItemHistory(
  db: Database,
  input: { itemId: number; suffixId: number; marketId: number; days?: number; limit?: number },
): Promise<History> {
  const days = clampInt(input.days, LIMITS.historyDaysDefault, 1, LIMITS.historyDaysMax);
  const limit = clampInt(input.limit, LIMITS.historyPointsDefault, 1, LIMITS.historyPointsMax);
  const result = await db.execute(sql`
    SELECT s.scanned_at, s.auctions, s.quantity, s.min_unit_buyout, s.median_unit_buyout
      FROM auctions.scan_item_summaries s
      JOIN auctions.scans c ON c.id = s.scan_id AND c.complete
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
    SELECT id, scanned_at, source, complete FROM auctions.scans
     WHERE market_id = ${input.marketId} ORDER BY scanned_at DESC LIMIT 1`);
  const head = scan.rows[0];
  if (!head) return null;
  const result = await db.execute(sql`
    SELECT x.*, ${suffixName(sql`x.suffix_id`)} AS suffix_name FROM (
      SELECT s.item_id, ${itemFact.name} AS name, ${itemFact.quality} AS quality, s.suffix_id, s.auctions, s.quantity, s.min_unit_buyout, s.median_unit_buyout
        FROM auctions.scan_item_summaries s ${joinItemFacts(sql`s.item_id`)}
       WHERE s.scan_id = ${num(head.id)}
       ORDER BY name, s.item_id, s.suffix_id
       LIMIT ${limit + 1}
    ) x
     ORDER BY x.name, x.item_id, x.suffix_id`);
  return {
    scannedAt: new Date(head.scanned_at as string),
    source: head.source as "upload" | "seed",
    complete: Boolean(head.complete),
    truncated: result.rows.length > limit,
    rows: result.rows.slice(0, limit).map((row) => ({
      itemId: num(row.item_id),
      name: (row.name as string | null) ?? itemLabel(num(row.item_id)),
      nameKnown: row.name !== null,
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

/** Deletes Blizzard API data past its expiry (ADR-001): snapshots, prices, price levels and item names. */
export async function purgeExpiredApiData(
  db: Database,
): Promise<{ snapshots: number; itemPrices: number; itemNames: number; priceLevels: number }> {
  const result = await db.execute(
    sql`SELECT snapshots, item_prices, item_names, price_levels FROM auctions.purge_expired_api_data()`,
  );
  const row = result.rows[0] ?? {};
  return {
    snapshots: num(row.snapshots ?? 0),
    itemPrices: num(row.item_prices ?? 0),
    itemNames: num(row.item_names ?? 0),
    priceLevels: num(row.price_levels ?? 0),
  };
}
