import { sql, type SQL } from "drizzle-orm";
import type { Database } from "@wow/db";
import { ITEM_FACTS, toItemFacts, type ItemFacts } from "../browse/query.js";
import { getItemOverview } from "../blizzard-queries.js";
import { DEAL_COLUMNS, toStoredDeal, type StoredDeal } from "../deals/query.js";
import type { DealKind } from "../deals/rule.js";
import { itemFact, joinItemFacts, suffixName } from "../item-facts.js";
import { SNAPSHOT_DATA_AT } from "../queries.js";

// What a person watches, what qualifies now, and what of that is new to them
// (ADR-010). Every function takes the user's id, which callers get from the
// session or the agent's token, and touches only that user's rows; an id of
// someone else's watch does nothing.
//
// A watch qualifies when the item asks its target price or less or, without a
// target, when the variant is among the deals.
//
// What qualifies is new until its owner has been shown it. No listing is new
// twice: an auction lasts two days at most and keeps its price, so whatever
// asks the shown price or more within two days, in Blizzard's time, may be the
// same one and stays quiet. A cheaper one is new, and so is anything later.
//
// Shown means named, one by one: whoever says "seen" passes back exactly what
// they named (ShownWatch), never "whatever qualifies now".

/** `named`: how many matches of one watch are named at once. */
export const WATCH_LIMITS = { perPerson: 200, target: 99_999_999_999, named: 10 } as const;

/** How long an auction can last (ADR-008). */
export const AUCTION_LASTS = sql.raw("interval '48 hours'");
const WATCH_LOCK = 7321;
const MAX_INT = 2_147_483_647;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export interface WatchKey {
  marketId: number;
  itemId: number;
  /** Null watches the item in any variant. */
  suffixId: number | null;
}

export interface WatchHit {
  suffixId: number;
  suffixName: string | null;
  unitPrice: number;
  /** Not shown to the person yet. */
  isNew: boolean;
}

export interface Watch extends ItemFacts {
  id: string;
  marketId: number;
  suffixId: number | null;
  suffixName: string | null;
  /** Copper per unit; null means "when it is a deal". */
  target: number | null;
  createdAt: Date;
  /** The data the rest is about; null when the market has none. */
  snapshotId: number | null;
  dataAt: Date | null;
  /** The cheapest listing of what is watched, or null when none is listed. */
  lowest: { suffixId: number; suffixName: string | null; unitPrice: number } | null;
  /** What qualifies, cheapest first, one entry per variant. Empty: nothing does. */
  hits: WatchHit[];
  isNew: boolean;
  /** For a target: the units at that price or less, and what they cost. */
  atTarget: { units: number; cost: number } | null;
  /** For a watch without a target: the best deal. */
  deal: StoredDeal | null;
}

export interface WatchCounts {
  watching: number;
  qualifying: number;
  fresh: number;
}

const num = (v: unknown): number => Number(v);
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const isInt = (v: unknown, min: number): v is number => Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= MAX_INT;

/**
 * The watches that `whose` picks, their markets' newest data, and what
 * qualifies in it: `mine`, `heads` and `found`. A watch without a target
 * takes every kind of deal unless `kinds` names some.
 */
export const foundForWatches = (whose: SQL, kinds?: readonly DealKind[]): SQL => sql`
    mine AS MATERIALIZED (
      SELECT * FROM auctions.watches WHERE ${whose}
    ), heads AS MATERIALIZED (
      SELECT h.* FROM (SELECT DISTINCT market_id FROM mine) m
       CROSS JOIN LATERAL (
         SELECT b.id, b.market_id, b.fetched_at, b.expires_at, ${SNAPSHOT_DATA_AT} AS data_at FROM auctions.live_api_snapshots b
          WHERE b.market_id = m.market_id ORDER BY b.fetched_at DESC, b.id DESC LIMIT 1
       ) h
    ), found AS (
      SELECT w.id AS watch_id, p.suffix_id, p.min_unit_buyout AS unit_price, h.data_at
        FROM mine w JOIN heads h USING (market_id)
        JOIN auctions.live_api_item_prices p
          ON p.snapshot_id = h.id AND p.item_id = w.item_id AND (w.suffix_id IS NULL OR p.suffix_id = w.suffix_id)
       WHERE p.min_unit_buyout <= w.target_unit_price
      UNION ALL
      SELECT w.id, d.suffix_id, d.from_unit_price, h.data_at
        FROM mine w JOIN heads h USING (market_id)
        JOIN auctions.live_api_deals d
          ON d.snapshot_id = h.id AND d.item_id = w.item_id AND (w.suffix_id IS NULL OR d.suffix_id = w.suffix_id)
       WHERE w.target_unit_price IS NULL${kinds ? sql` AND d.kind IN ${[...kinds]}` : sql``}
    )`;

/** The user's watches and what qualifies, with what of it is new to them on the site. */
const qualifying = (userId: string, marketId?: number): SQL => sql`
    ${foundForWatches(sql`user_id = ${userId}${marketId === undefined ? sql`` : sql` AND market_id = ${marketId}`}`)}, hits AS MATERIALIZED (
      SELECT f.watch_id, f.suffix_id, f.unit_price,
             NOT EXISTS (SELECT 1 FROM auctions.live_api_watch_seen s
                          WHERE s.watch_id = f.watch_id AND s.suffix_id = f.suffix_id
                            AND s.unit_price <= f.unit_price AND f.data_at <= s.data_at + ${AUCTION_LASTS}) AS is_new
        FROM found f
    )`;

/** How many watches the user has, how many qualify now, and how many of those are new to them. */
export async function countWatches(db: Database, userId: string): Promise<WatchCounts> {
  const result = await db.execute(sql`
    WITH ${qualifying(userId)}
    SELECT (SELECT count(*) FROM mine) AS watching,
           count(DISTINCT watch_id) AS qualifying,
           count(DISTINCT watch_id) FILTER (WHERE is_new) AS fresh
      FROM hits`);
  const row = result.rows[0]!;
  return { watching: num(row.watching), qualifying: num(row.qualifying), fresh: num(row.fresh) };
}

/** The user's watches: what is new first, then what else qualifies, then the rest by name. */
export async function listWatches(db: Database, input: { userId: string; marketId?: number }): Promise<Watch[]> {
  const result = await db.execute(sql`
    WITH ${qualifying(input.userId, input.marketId)}
    SELECT t.id, t.market_id, t.item_id, t.suffix_id AS watched_suffix_id, t.target_unit_price, t.created_at, ${ITEM_FACTS},
           ${suffixName(sql`t.suffix_id`)} AS watched_suffix_name,
           h.id AS snapshot_id, h.data_at,
           low.suffix_id AS low_suffix_id, ${suffixName(sql`low.suffix_id`)} AS low_suffix_name, low.min_unit_buyout AS low,
           (SELECT json_agg(json_build_object('suffixId', x.suffix_id, 'suffixName', ${suffixName(sql`x.suffix_id`)}, 'unitPrice', x.unit_price, 'isNew', x.is_new) ORDER BY x.unit_price, x.suffix_id)
              FROM hits x WHERE x.watch_id = t.id) AS hits,
           lot.units AS target_units, lot.cost AS target_cost, ${DEAL_COLUMNS}
      FROM mine t
      LEFT JOIN heads h ON h.market_id = t.market_id ${joinItemFacts(sql`t.item_id`)}
      LEFT JOIN LATERAL (
        SELECT p.suffix_id, p.min_unit_buyout FROM auctions.live_api_item_prices p
         WHERE p.snapshot_id = h.id AND p.item_id = t.item_id AND (t.suffix_id IS NULL OR p.suffix_id = t.suffix_id)
           AND p.min_unit_buyout IS NOT NULL
         ORDER BY p.min_unit_buyout, p.suffix_id LIMIT 1
      ) low ON true
      LEFT JOIN LATERAL (
        SELECT sum(l.quantity) AS units, least(sum(l.quantity::numeric * l.unit_price), ${Number.MAX_SAFE_INTEGER}::bigint) AS cost FROM auctions.live_api_price_levels l
         WHERE l.snapshot_id = h.id AND l.item_id = t.item_id AND (t.suffix_id IS NULL OR l.suffix_id = t.suffix_id)
           AND l.unit_price <= t.target_unit_price
      ) lot ON true
      LEFT JOIN LATERAL (
        SELECT d.* FROM auctions.live_api_deals d
         WHERE t.target_unit_price IS NULL AND d.snapshot_id = h.id AND d.item_id = t.item_id AND (t.suffix_id IS NULL OR d.suffix_id = t.suffix_id)
         ORDER BY d.gain DESC, d.suffix_id LIMIT 1
      ) deal ON true
     ORDER BY lower(${itemFact.name}) NULLS LAST, t.item_id, t.suffix_id NULLS FIRST
     LIMIT ${WATCH_LIMITS.perPerson}`);
  const watches = result.rows.map((row): Watch => {
    const hits = (row.hits as WatchHit[] | null) ?? [];
    return {
      ...toItemFacts(row),
      id: String(row.id),
      marketId: num(row.market_id),
      suffixId: numOrNull(row.watched_suffix_id),
      suffixName: (row.watched_suffix_name as string | null) ?? null,
      target: numOrNull(row.target_unit_price),
      createdAt: new Date(row.created_at as string),
      snapshotId: numOrNull(row.snapshot_id),
      dataAt: row.data_at ? new Date(row.data_at as string) : null,
      lowest: row.low === null ? null : { suffixId: num(row.low_suffix_id), suffixName: (row.low_suffix_name as string | null) ?? null, unitPrice: num(row.low) },
      hits,
      isNew: hits.some((hit) => hit.isNew),
      atTarget: hits.length > 0 && row.target_units !== null ? { units: num(row.target_units), cost: num(row.target_cost) } : null,
      deal: row.kind === null ? null : toStoredDeal(row),
    };
  });
  const rank = (w: Watch) => (w.isNew ? 0 : w.hits.length > 0 ? 1 : 2);
  return watches.sort((a, b) => rank(a) - rank(b));
}

/** What the user watches in a market, for marking items in a list: item id to the suffixes watched, null for any. */
export async function watchedItems(db: Database, input: { userId: string; marketId: number }): Promise<Map<number, (number | null)[]>> {
  const result = await db.execute(sql`
    SELECT item_id, suffix_id FROM auctions.watches
     WHERE user_id = ${input.userId} AND market_id = ${input.marketId}
     ORDER BY item_id, suffix_id NULLS FIRST LIMIT ${WATCH_LIMITS.perPerson}`);
  const items = new Map<number, (number | null)[]>();
  for (const row of result.rows) items.set(num(row.item_id), [...(items.get(num(row.item_id)) ?? []), numOrNull(row.suffix_id)]);
  return items;
}

/** The user's watch on exactly this item and variant, or null. */
export async function findWatch(db: Database, input: WatchKey & { userId: string }): Promise<{ id: string; target: number | null } | null> {
  const result = await db.execute(sql`
    SELECT id, target_unit_price FROM auctions.watches
     WHERE user_id = ${input.userId} AND market_id = ${input.marketId} AND item_id = ${input.itemId}
       AND suffix_id IS NOT DISTINCT FROM ${input.suffixId}`);
  const row = result.rows[0];
  return row ? { id: String(row.id), target: numOrNull(row.target_unit_price) } : null;
}

export type SaveWatchResult = { status: "saved"; id: string } | { status: "unknown_item" | "bad_target" | "full" };

/** Starts watching, or changes the target of a watch that is there. */
export async function saveWatch(db: Database, input: WatchKey & { userId: string; target: number | null }): Promise<SaveWatchResult> {
  const { userId, marketId, itemId, suffixId, target } = input;
  if (target !== null && (!Number.isSafeInteger(target) || target < 1 || target > WATCH_LIMITS.target)) return { status: "bad_target" };
  if (!isInt(itemId, 1) || (suffixId !== null && !isInt(suffixId, -MAX_INT))) return { status: "unknown_item" };
  const item = await getItemOverview(db, itemId, marketId);
  if (!item || (suffixId !== null && !item.variants.some((v) => v.suffixId === suffixId))) return { status: "unknown_item" };
  return db.transaction(async (tx) => {
    // One change per person at a time, so two at once cannot pass the limit together.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${WATCH_LOCK}, hashtext(${userId}))`);
    const changed = await tx.execute(sql`
      UPDATE auctions.watches SET target_unit_price = ${target}
       WHERE user_id = ${userId} AND market_id = ${marketId} AND item_id = ${itemId} AND suffix_id IS NOT DISTINCT FROM ${suffixId}
      RETURNING id`);
    if (changed.rows[0]) return { status: "saved", id: String(changed.rows[0].id) };
    const count = await tx.execute(sql`SELECT count(*) AS n FROM auctions.watches WHERE user_id = ${userId}`);
    if (num(count.rows[0]!.n) >= WATCH_LIMITS.perPerson) return { status: "full" };
    const added = await tx.execute(sql`
      INSERT INTO auctions.watches (user_id, market_id, item_id, suffix_id, target_unit_price)
      VALUES (${userId}, ${marketId}, ${itemId}, ${suffixId}, ${target}) RETURNING id`);
    return { status: "saved", id: String(added.rows[0]!.id) };
  });
}

/** Stops watching. False when the user has no such watch. */
export async function removeWatch(db: Database, input: { userId: string; id: string }): Promise<boolean> {
  if (!UUID.test(input.id)) return false;
  const result = await db.execute(sql`DELETE FROM auctions.watches WHERE id = ${input.id} AND user_id = ${input.userId}`);
  return (result.rowCount ?? 0) > 0;
}

/** The same by item and variant, for a page that knows no watch ids. */
export async function removeWatchOn(db: Database, input: WatchKey & { userId: string }): Promise<boolean> {
  const watch = await findWatch(db, input);
  return watch !== null && removeWatch(db, { userId: input.userId, id: watch.id });
}

/** What a page or an agent showed: a watch, the data it was shown from, and what qualified. */
export interface ShownWatch {
  watchId: string;
  snapshotId: number;
  hits: { suffixId: number; unitPrice: number }[];
}

/**
 * The matches of a watch that pages and tools name: new ones first, then the
 * cheapest. One beyond the limit is not shown, so it stays new and gets its turn.
 */
export const namedHits = (w: Pick<Watch, "hits">): WatchHit[] => [...w.hits].sort((a, b) => Number(b.isNew) - Number(a.isNew)).slice(0, WATCH_LIMITS.named);

export const shownWatches = (watches: readonly Watch[]): ShownWatch[] =>
  watches.flatMap((w) => (w.snapshotId === null ? [] : [{ watchId: w.id, snapshotId: w.snapshotId, hits: namedHits(w).map(({ suffixId, unitPrice }) => ({ suffixId, unitPrice })) }]));

/**
 * Remembers what the user has been shown, and says how many of the matches it
 * took. It takes a match only on the user's own watch and at the price the data
 * really held. What was shown before is forgotten only when the data shows it
 * is gone: a listing that merely stopped being a deal could become one again.
 *
 * What was shown may be hours old by now. Then newer memory stays, and a
 * listing that has gone since is not remembered: the next one is news.
 */
export async function markWatchesSeen(db: Database, input: { userId: string; shown: readonly ShownWatch[] }): Promise<number> {
  const shown = input.shown.filter((w) => UUID.test(w.watchId) && Number.isSafeInteger(w.snapshotId)).slice(0, WATCH_LIMITS.perPerson);
  if (shown.length === 0) return 0;
  const rows = shown.flatMap((w): { watch_id: string; snapshot_id: number; suffix_id: number | null; unit_price: number | null }[] => {
    const hits = w.hits.filter((hit) => isInt(hit.suffixId, -MAX_INT) && Number.isSafeInteger(hit.unitPrice) && hit.unitPrice > 0).slice(0, WATCH_LIMITS.named);
    const of = { watch_id: w.watchId, snapshot_id: w.snapshotId };
    return hits.length > 0 ? hits.map((hit) => ({ ...of, suffix_id: hit.suffixId, unit_price: hit.unitPrice })) : [{ ...of, suffix_id: null, unit_price: null }];
  });
  // Only the user's own watches, each with a live snapshot of its own market.
  const own = sql`
      SELECT w.id AS watch_id, w.item_id, w.market_id, x.suffix_id, x.unit_price, b.id AS snapshot_id, ${SNAPSHOT_DATA_AT} AS data_at, b.fetched_at, b.expires_at
        FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS x (watch_id uuid, snapshot_id bigint, suffix_id integer, unit_price bigint)
        JOIN auctions.watches w ON w.id = x.watch_id AND w.user_id = ${input.userId}
        JOIN auctions.live_api_snapshots b ON b.id = x.snapshot_id AND b.market_id = w.market_id
       WHERE x.suffix_id IS NULL
          OR EXISTS (SELECT 1 FROM auctions.live_api_item_prices p
                      WHERE p.snapshot_id = b.id AND p.item_id = w.item_id AND p.suffix_id = x.suffix_id AND p.min_unit_buyout = x.unit_price)`;
  return db.transaction(async (tx) => {
    // The lock keeps two open pages from inserting the same row at once.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${WATCH_LOCK}, hashtext(${input.userId}))`);
    await tx.execute(sql`
      WITH own AS MATERIALIZED (${own})
      DELETE FROM auctions.api_watch_seen s USING own
       WHERE own.watch_id = s.watch_id AND s.data_at <= own.data_at
         AND (own.suffix_id = s.suffix_id
              OR NOT EXISTS (SELECT 1 FROM auctions.live_api_item_prices p
                              WHERE p.snapshot_id = own.snapshot_id AND p.item_id = own.item_id AND p.suffix_id = s.suffix_id
                                AND p.min_unit_buyout <= s.unit_price))`);
    const taken = await tx.execute(sql`
      WITH own AS MATERIALIZED (${own}), added AS (
        INSERT INTO auctions.api_watch_seen (watch_id, suffix_id, unit_price, data_at, fetched_at, expires_at)
        SELECT watch_id, suffix_id, unit_price, data_at, fetched_at, expires_at FROM own
         WHERE suffix_id IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM auctions.live_api_snapshots later
                            WHERE later.market_id = own.market_id AND later.fetched_at > own.fetched_at
                              AND NOT EXISTS (SELECT 1 FROM auctions.live_api_item_prices p
                                               WHERE p.snapshot_id = later.id AND p.item_id = own.item_id AND p.suffix_id = own.suffix_id
                                                 AND p.min_unit_buyout <= own.unit_price))
         ORDER BY data_at DESC
        ON CONFLICT (watch_id, suffix_id) DO NOTHING
      )
      SELECT count(suffix_id) AS n FROM own`);
    return num(taken.rows[0]!.n);
  });
}
