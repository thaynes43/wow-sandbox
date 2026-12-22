import { sql } from "drizzle-orm";
import type { Database } from "@wow/db";
import { DETAILS_VERSION } from "../details.js";
import type { FeedMarket } from "./config.js";
import type { ItemResult } from "./items.js";
import type { LevelRow, PriceRow } from "./summarize.js";

// Database side of the feed (ADR-003). It writes only to the API tables:
// auctions.api_snapshots, auctions.api_item_prices and auctions.api_item_names.
// The permanent tables (scans, scan_item_summaries, items, item_variants) are
// never written here. auctions.markets is configuration, not API data.

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** API prices are kept 29 days, so the hourly purge removes them before day 30. */
export const PRICE_RETENTION_MS = 29 * DAY;
/** A name Blizzard gave us lives as long as a price. */
export const NAME_RETENTION_MS = 29 * DAY;
/** "Blizzard has no such item" is asked again after a week. */
export const MISSING_NAME_RETENTION_MS = 7 * DAY;
/** Names this close to expiry are fetched again before they lapse. */
export const NAME_REFRESH_MS = 3 * DAY;
/** Every snapshot is kept this long; older ones thin to one per UTC day. */
export const KEEP_ALL_MS = 24 * HOUR;

const INSERT_CHUNK = 1000;
/** First key of the per-market advisory lock taken while a snapshot is written. */
const SNAPSHOT_LOCK = 7319;

export interface PreviousSnapshot {
  id: number;
  houseId: number | null;
  fetchedAt: Date;
  auctionsModifiedAt: Date | null;
  commoditiesModifiedAt: Date | null;
  auctionCount: number;
  commodityCount: number;
}

const date = (v: unknown): Date | null => (v ? new Date(v as string) : null);

/** The market's id, created if it is new. Markets are configuration, not API data. */
export async function ensureMarket(db: Database, market: FeedMarket): Promise<number> {
  await db.execute(sql`
    INSERT INTO auctions.markets (region, ruleset, faction)
    VALUES (${market.region}, ${market.ruleset}, ${market.faction})
    ON CONFLICT (region, ruleset, faction) DO NOTHING`);
  const result = await db.execute(sql`
    SELECT id FROM auctions.markets
     WHERE region = ${market.region} AND ruleset = ${market.ruleset} AND faction = ${market.faction}`);
  return Number(result.rows[0]!.id);
}

/** The newest live snapshot of a market, if any. */
export async function previousSnapshot(db: Database, marketId: number): Promise<PreviousSnapshot | null> {
  const result = await db.execute(sql`
    SELECT id, house_id, fetched_at, auctions_modified_at, commodities_modified_at, auction_count, commodity_count
      FROM auctions.live_api_snapshots
     WHERE market_id = ${marketId}
     ORDER BY fetched_at DESC LIMIT 1`);
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: Number(row.id),
    houseId: row.house_id === null ? null : Number(row.house_id),
    fetchedAt: new Date(row.fetched_at as string),
    auctionsModifiedAt: date(row.auctions_modified_at),
    commoditiesModifiedAt: date(row.commodities_modified_at),
    auctionCount: Number(row.auction_count),
    commodityCount: Number(row.commodity_count),
  };
}

export interface NewSnapshot {
  marketId: number;
  houseId: number;
  fetchedAt: Date;
  auctionsModifiedAt: Date | null;
  commoditiesModifiedAt: Date | null;
  auctionCount: number;
  commodityCount: number;
  skippedCount: number;
  rows: PriceRow[];
  levels: Omit<LevelRow, "auctions">[];
}

async function insertChunks<T>(
  tx: Pick<Database, "execute">,
  rows: readonly T[],
  size: number,
  build: (chunk: readonly T[]) => ReturnType<typeof sql>,
): Promise<void> {
  for (let i = 0; i < rows.length; i += size) await tx.execute(build(rows.slice(i, i + size)));
}

/**
 * Writes a snapshot, its rows, its price levels and its item totals in one
 * transaction: all of it or none. The market's previous levels and totals are
 * deleted in the same transaction, so only the newest snapshot has them and a
 * reader sees either the old set or the new one, never a mix or a gap.
 */
export async function writeSnapshot(db: Database, snapshot: NewSnapshot): Promise<number> {
  const expiresAt = new Date(snapshot.fetchedAt.getTime() + PRICE_RETENTION_MS);
  return db.transaction(async (tx) => {
    // One writer per market at a time, so two runs cannot both keep levels.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${SNAPSHOT_LOCK}, ${snapshot.marketId})`);
    const inserted = await tx.execute(sql`
      INSERT INTO auctions.api_snapshots
        (market_id, fetched_at, expires_at, house_id, auctions_modified_at, commodities_modified_at,
         auction_count, commodity_count, skipped_count)
      VALUES (${snapshot.marketId}, ${snapshot.fetchedAt}, ${expiresAt}, ${snapshot.houseId},
              ${snapshot.auctionsModifiedAt}, ${snapshot.commoditiesModifiedAt},
              ${snapshot.auctionCount}, ${snapshot.commodityCount}, ${snapshot.skippedCount})
      RETURNING id`);
    const id = Number(inserted.rows[0]!.id);
    const { marketId, fetchedAt } = snapshot;
    await insertChunks(tx, snapshot.rows, INSERT_CHUNK, (chunk) => sql`
      INSERT INTO auctions.api_item_prices
        (snapshot_id, market_id, fetched_at, expires_at, item_id, suffix_id, auctions, quantity,
         min_unit_buyout, median_unit_buyout, third_unit_buyout, middle_unit_buyout)
      VALUES ${sql.join(
        chunk.map(
          (r) => sql`(${id}, ${marketId}, ${fetchedAt}, ${expiresAt}, ${r.itemId}, ${r.suffixId},
                      ${r.auctions}, ${r.quantity}, ${r.minUnitBuyout}, ${r.medianUnitBuyout},
                      ${r.thirdUnitBuyout}, ${r.middleUnitBuyout})`,
        ),
        sql`, `,
      )}`);
    await tx.execute(sql`DELETE FROM auctions.api_price_levels WHERE market_id = ${marketId}`);
    await insertChunks(tx, snapshot.levels, INSERT_CHUNK, (chunk) => sql`
      INSERT INTO auctions.api_price_levels
        (snapshot_id, market_id, fetched_at, expires_at, item_id, suffix_id, unit_price, quantity)
      VALUES ${sql.join(
        chunk.map((l) => sql`(${id}, ${marketId}, ${fetchedAt}, ${expiresAt}, ${l.itemId}, ${l.suffixId}, ${l.unitPrice}, ${l.quantity})`),
        sql`, `,
      )}`);
    // The item list and the snapshot to compare with (migration 0006).
    await tx.execute(sql`SELECT auctions.build_api_item_totals(${id})`);
    return id;
  });
}

/**
 * Keeps every snapshot of the last KEEP_ALL_MS, then only the newest of each
 * UTC day, plus the one the market's newest snapshot is compared with (it is
 * about 24 hours old, so it would often go within the hour). Deleting early is always allowed; it keeps the shared database
 * small (about 25,000 rows per snapshot). Returns how many snapshots went.
 */
export async function thinSnapshots(db: Database, marketId: number, now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - KEEP_ALL_MS);
  const result = await db.execute(sql`
    DELETE FROM auctions.api_snapshots s
     WHERE s.market_id = ${marketId}
       AND s.fetched_at < ${cutoff}
       AND s.id IS DISTINCT FROM (
         SELECT n.compared_snapshot_id FROM auctions.api_snapshots n
          WHERE n.market_id = ${marketId} ORDER BY n.fetched_at DESC, n.id DESC LIMIT 1)
       AND s.id <> (
         SELECT x.id FROM auctions.api_snapshots x
          WHERE x.market_id = s.market_id
            AND (x.fetched_at AT TIME ZONE 'UTC')::date = (s.fetched_at AT TIME ZONE 'UTC')::date
          ORDER BY x.fetched_at DESC, x.id DESC
          LIMIT 1)`);
  return result.rowCount ?? 0;
}

/** True for an item with no live record, with a name about to lapse, or with details of an older shape or none. */
const needsLookup = () => sql`(n.item_id IS NULL OR (n.found AND (
  n.expires_at < ${new Date(Date.now() + NAME_REFRESH_MS)} OR d.details_version IS DISTINCT FROM ${DETAILS_VERSION})))`;

/**
 * Of the items a section asks for, those that need a lookup, in the order
 * given; then what the recipes among them make and take. A recipe's record is
 * what says that, so those ids turn up once the recipe itself is stored.
 */
export async function wantedNeedingLookup(db: Database, wanted: readonly number[], limit: number): Promise<number[]> {
  if (limit <= 0 || wanted.length === 0) return [];
  const result = await db.execute(sql`
    WITH wanted AS (
      SELECT id, ord FROM unnest(${sql.param([...wanted])}::int[]) WITH ORDINALITY AS w (id, ord)
    ), candidates AS (
      SELECT id, ord, 0 AS step FROM wanted
      UNION ALL
      SELECT part.id::int, w.ord, 1
        FROM wanted w
        JOIN auctions.live_api_item_details r ON r.item_id = w.id
       CROSS JOIN LATERAL (
         SELECT r.details #>> '{recipe,item,id}' AS id
         UNION ALL
         SELECT m ->> 'id' FROM jsonb_array_elements(r.details #> '{recipe,materials}') AS m
       ) part
       WHERE part.id IS NOT NULL
    )
    SELECT c.id
      FROM candidates c
      LEFT JOIN auctions.live_api_item_names n ON n.item_id = c.id
      LEFT JOIN auctions.live_api_item_details d ON d.item_id = c.id
     WHERE ${needsLookup()}
     GROUP BY c.id
     ORDER BY min(c.step), min(c.ord)
     LIMIT ${limit}`);
  return result.rows.map((r) => Number(r.id));
}

/**
 * Items listed in these snapshots that need a lookup: names about to lapse
 * first, then the most-listed items. A "not found" record is asked again only
 * once it has expired.
 */
export async function listedNeedingLookup(db: Database, snapshotIds: readonly number[], limit: number): Promise<number[]> {
  if (limit <= 0 || snapshotIds.length === 0) return [];
  const result = await db.execute(sql`
    SELECT p.item_id
      FROM auctions.live_api_item_prices p
      LEFT JOIN auctions.live_api_item_names n ON n.item_id = p.item_id
      LEFT JOIN auctions.live_api_item_details d ON d.item_id = p.item_id
     WHERE p.snapshot_id IN ${[...snapshotIds]} AND ${needsLookup()}
     GROUP BY p.item_id, n.expires_at
     ORDER BY CASE WHEN n.expires_at < ${new Date(Date.now() + NAME_REFRESH_MS)} THEN n.expires_at END NULLS LAST,
              sum(p.auctions) DESC, p.item_id
     LIMIT ${limit}`);
  return result.rows.map((r) => Number(r.item_id));
}

/** Stores looked-up items. A refresh replaces the row: API rows are never re-dated in place. */
export async function storeItems(db: Database, items: readonly ItemResult[], fetchedAt: Date = new Date()): Promise<void> {
  if (items.length === 0) return;
  await db.transaction(async (tx) => {
    await tx.execute(sql`DELETE FROM auctions.api_item_names WHERE item_id IN ${items.map((i) => i.itemId)}`);
    const values = sql.join(
      items.map(({ itemId, found, name, quality, category: c, details }) => {
        const expires = new Date(fetchedAt.getTime() + (found ? NAME_RETENTION_MS : MISSING_NAME_RETENTION_MS));
        return sql`(${itemId}, ${found}, ${name}, ${quality}, ${c?.classId ?? null}, ${c?.className ?? null}, ${c?.subclassId ?? null},
                    ${c?.subclassName ?? null}, ${c?.inventoryType ?? null}, ${c?.itemLevel ?? null}, ${c?.requiredLevel ?? null},
                    ${details ? JSON.stringify(details) : null}::jsonb, ${details ? DETAILS_VERSION : null}, ${fetchedAt}, ${expires})`;
      }),
      sql`, `,
    );
    await tx.execute(sql`
      INSERT INTO auctions.api_item_names
        (item_id, found, name, quality, item_class_id, item_class, item_subclass_id, item_subclass,
         inventory_type, item_level, required_level, details, details_version, fetched_at, expires_at)
      VALUES ${values}`);
  });
}
