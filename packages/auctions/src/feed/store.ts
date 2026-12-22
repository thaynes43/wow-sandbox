import { sql } from "drizzle-orm";
import type { Database } from "@wow/db";
import type { FeedMarket } from "./config.js";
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
  levels: LevelRow[];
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
 * Writes a snapshot, its rows and its price levels in one transaction: all of
 * it or none. The market's previous price levels are deleted in the same
 * transaction, so only the newest snapshot has levels and a reader sees
 * either the old set or the new one, never a mix or a gap.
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
         min_unit_buyout, median_unit_buyout)
      VALUES ${sql.join(
        chunk.map(
          (r) => sql`(${id}, ${marketId}, ${fetchedAt}, ${expiresAt}, ${r.itemId}, ${r.suffixId},
                      ${r.auctions}, ${r.quantity}, ${r.minUnitBuyout}, ${r.medianUnitBuyout})`,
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
    return id;
  });
}

/**
 * Keeps every snapshot of the last KEEP_ALL_MS, then only the newest of each
 * UTC day. Deleting early is always allowed; it keeps the shared database
 * small (about 25,000 rows per snapshot). Returns how many snapshots went.
 */
export async function thinSnapshots(db: Database, marketId: number, now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - KEEP_ALL_MS);
  const result = await db.execute(sql`
    DELETE FROM auctions.api_snapshots s
     WHERE s.market_id = ${marketId}
       AND s.fetched_at < ${cutoff}
       AND s.id <> (
         SELECT x.id FROM auctions.api_snapshots x
          WHERE x.market_id = s.market_id
            AND (x.fetched_at AT TIME ZONE 'UTC')::date = (s.fetched_at AT TIME ZONE 'UTC')::date
          ORDER BY x.fetched_at DESC, x.id DESC
          LIMIT 1)`);
  return result.rowCount ?? 0;
}

/**
 * Item ids in a snapshot that need a name lookup: no live record yet, or a
 * found name that expires within NAME_REFRESH_MS. A "not found" record is
 * asked again only once it has expired. Names we own (auctions.items) are not
 * looked up. Soon-to-expire names first, then the most-listed items.
 */
export async function idsNeedingNames(db: Database, snapshotId: number, limit: number): Promise<number[]> {
  if (limit <= 0) return [];
  const refreshBefore = new Date(Date.now() + NAME_REFRESH_MS);
  const result = await db.execute(sql`
    SELECT p.item_id
      FROM auctions.live_api_item_prices p
      LEFT JOIN auctions.live_api_item_names n ON n.item_id = p.item_id
     WHERE p.snapshot_id = ${snapshotId}
       AND NOT EXISTS (SELECT 1 FROM auctions.items i WHERE i.id = p.item_id)
       AND (n.item_id IS NULL OR (n.found AND n.expires_at < ${refreshBefore}))
     GROUP BY p.item_id, n.expires_at
     ORDER BY (n.expires_at IS NULL), n.expires_at, sum(p.auctions) DESC, p.item_id
     LIMIT ${limit}`);
  return result.rows.map((r) => Number(r.item_id));
}

export interface NameResult {
  itemId: number;
  found: boolean;
  name: string | null;
  quality: number | null;
}

/** Stores looked-up names. A refresh replaces the row: API rows are never re-dated in place. */
export async function storeNames(db: Database, names: NameResult[], fetchedAt: Date = new Date()): Promise<void> {
  if (names.length === 0) return;
  await db.transaction(async (tx) => {
    const ids = names.map((n) => n.itemId);
    await tx.execute(sql`DELETE FROM auctions.api_item_names WHERE item_id IN ${ids}`);
    const values = sql.join(
      names.map((n) => {
        const expires = new Date(fetchedAt.getTime() + (n.found ? NAME_RETENTION_MS : MISSING_NAME_RETENTION_MS));
        return sql`(${n.itemId}, ${n.found}, ${n.found ? n.name : null}, ${n.found ? n.quality : null}, ${fetchedAt}, ${expires})`;
      }),
      sql`, `,
    );
    await tx.execute(sql`
      INSERT INTO auctions.api_item_names (item_id, found, name, quality, fetched_at, expires_at) VALUES ${values}`);
  });
}
