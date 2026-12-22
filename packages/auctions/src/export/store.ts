import { sql } from "drizzle-orm";
import type { Database } from "@wow/db";
import { ExportRefused } from "./errors.js";
import type { UploadMarket } from "./market-key.js";
import type { PickedScan } from "./pick-scan.js";
import type { ItemNameReport, ScanLevel, ScanRow, ScanSummary } from "./summarize-house.js";

// Writes an uploaded scan to the permanent tables (ADR-008). All of it or none,
// under one lock per market.

type Tx = Pick<Database, "execute">;

/** First key of the per-market advisory lock. The feed uses 7319. */
const SCAN_LOCK = 7320;
const CHUNK = 5000;

export type StoreResult =
  | { status: "stored"; scanId: number; namesAdded: number; newest: boolean }
  | { status: "duplicate"; scanId: number };

export async function storeScan(
  db: Database,
  input: { userId: string; market: UploadMarket; scan: PickedScan; summary: ScanSummary },
): Promise<StoreResult> {
  const { userId, market, scan, summary } = input;
  const scannedAt = new Date(scan.at * 1000);
  return db.transaction(async (tx) => {
    await tx.execute(sql`
      INSERT INTO auctions.markets (region, ruleset, faction)
      VALUES (${market.region}, ${market.ruleset}, ${market.faction})
      ON CONFLICT (region, ruleset, faction) DO NOTHING`);
    const marketRow = await tx.execute(sql`SELECT id FROM auctions.markets WHERE slug = ${market.slug}`);
    const marketId = Number(marketRow.rows[0]!.id);
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${SCAN_LOCK}, ${marketId})`);

    // Sample data gives way to the first real scan of its market.
    await tx.execute(sql`DELETE FROM auctions.scans WHERE market_id = ${marketId} AND source = 'seed'`);

    const same = await tx.execute(sql`
      SELECT id, complete FROM auctions.scans WHERE market_id = ${marketId} AND scanned_at = ${scannedAt}`);
    if (same.rows[0]) {
      // The scan is known. A complete picture of it replaces a partial one.
      if (same.rows[0].complete || !scan.complete) return { status: "duplicate", scanId: Number(same.rows[0].id) };
      await tx.execute(sql`DELETE FROM auctions.scans WHERE id = ${Number(same.rows[0].id)}`);
    }
    const newerRow = await tx.execute(sql`
      SELECT count(*)::int AS any, count(*) FILTER (WHERE complete)::int AS complete
        FROM auctions.scans WHERE market_id = ${marketId} AND scanned_at > ${scannedAt}`);
    const newest = Number(newerRow.rows[0]!.any) === 0;
    const newestComplete = scan.complete && Number(newerRow.rows[0]!.complete) === 0;
    if (!scan.complete && !newest) {
      throw new ExportRefused("old_partial", "This scan is partial and older than the newest one, so it was not stored.");
    }

    const inserted = await tx.execute(sql`
      INSERT INTO auctions.scans (market_id, scanned_at, source, uploaded_by, complete, listings)
      VALUES (${marketId}, ${scannedAt}, 'upload', ${userId}, ${scan.complete}, ${summary.listings})
      RETURNING id`);
    const scanId = Number(inserted.rows[0]!.id);
    // A partial scan is only worth something while it is the newest.
    await tx.execute(sql`
      DELETE FROM auctions.scans WHERE market_id = ${marketId} AND NOT complete AND scanned_at < ${scannedAt}`);

    await insertRows(tx, { scanId, marketId, scannedAt }, summary.rows);
    if (newestComplete) await replaceLevels(tx, { scanId, marketId }, summary.levels);
    const namesAdded = await applyNames(tx, userId, summary);
    await nameSuffixes(tx, summary.rows);
    return { status: "stored", scanId, namesAdded, newest };
  });
}

const column = <T, V>(rows: readonly T[], pick: (row: T) => V) => sql.param(rows.map(pick));

async function insertRows(tx: Tx, scan: { scanId: number; marketId: number; scannedAt: Date }, rows: readonly ScanRow[]): Promise<void> {
  for (let i = 0; i < rows.length; i += CHUNK) {
    const chunk = rows.slice(i, i + CHUNK);
    await tx.execute(sql`
      INSERT INTO auctions.item_variants (item_id, suffix_id)
      SELECT * FROM unnest(${column(chunk, (r) => r.itemId)}::int[], ${column(chunk, (r) => r.suffixId)}::int[])
      ON CONFLICT DO NOTHING`);
    await tx.execute(sql`
      INSERT INTO auctions.scan_item_summaries
        (scan_id, market_id, scanned_at, item_id, suffix_id, auctions, quantity,
         min_unit_buyout, second_unit_buyout, median_unit_buyout, min_unit_bid, seen_at)
      SELECT ${scan.scanId}::bigint, ${scan.marketId}::smallint, ${scan.scannedAt}::timestamptz,
             r.item_id, r.suffix_id, r.auctions, r.quantity, r.low, r.second, r.median, r.bid, to_timestamp(r.seen)
        FROM unnest(${column(chunk, (r) => r.itemId)}::int[], ${column(chunk, (r) => r.suffixId)}::int[],
                    ${column(chunk, (r) => r.auctions)}::int[], ${column(chunk, (r) => r.quantity)}::int[],
                    ${column(chunk, (r) => r.minUnitBuyout)}::bigint[], ${column(chunk, (r) => r.secondUnitBuyout)}::bigint[],
                    ${column(chunk, (r) => r.medianUnitBuyout)}::bigint[], ${column(chunk, (r) => r.minUnitBid)}::bigint[],
                    ${column(chunk, (r) => r.seenAt)}::bigint[])
          AS r (item_id, suffix_id, auctions, quantity, low, second, median, bid, seen)`);
  }
}

/** Only a market's newest complete scan keeps price levels (ADR-003 decision 7). */
async function replaceLevels(tx: Tx, scan: { scanId: number; marketId: number }, levels: readonly ScanLevel[]): Promise<void> {
  await tx.execute(sql`
    DELETE FROM auctions.scan_price_levels WHERE scan_id IN (SELECT id FROM auctions.scans WHERE market_id = ${scan.marketId})`);
  for (let i = 0; i < levels.length; i += CHUNK) {
    const chunk = levels.slice(i, i + CHUNK);
    await tx.execute(sql`
      INSERT INTO auctions.scan_price_levels (scan_id, item_id, suffix_id, unit_price, quantity)
      SELECT ${scan.scanId}::bigint, l.* FROM unnest(
        ${column(chunk, (l) => l.itemId)}::int[], ${column(chunk, (l) => l.suffixId)}::int[],
        ${column(chunk, (l) => l.unitPrice)}::bigint[], ${column(chunk, (l) => l.quantity)}::int[]) AS l`);
  }
}

/** Known names needed before a disagreement means anything, and how much of it is tolerated. */
const NAME_CHECK_MIN = 20;
const NAME_CHECK_MAX_WRONG = 0.1;

/**
 * Names from an upload (ADR-008). The first report names an item or a suffix;
 * changing a name takes two people who agree. A name Blizzard contradicts is
 * dropped, and when many are contradicted (another language, or made up) the
 * upload names nothing. Returns how many items got a name.
 */
async function applyNames(tx: Tx, userId: string, summary: ScanSummary): Promise<number> {
  const names = summary.itemNames;
  const ids = column(names, (n) => n.id);
  const texts = column(names, (n) => n.name);
  const known = await tx.execute(sql`
    SELECT r.id, (n.name IS NOT NULL AND lower(n.name) <> lower(r.name)) AS blizzard_disagrees,
           (lower(coalesce(n.name, i.name)) <> lower(r.name)) AS wrong
      FROM unnest(${ids}::int[], ${texts}::text[]) AS r (id, name)
      LEFT JOIN auctions.live_api_item_names n ON n.item_id = r.id AND n.found
      LEFT JOIN auctions.items i ON i.id = r.id
     WHERE n.item_id IS NOT NULL OR i.id IS NOT NULL`);
  const wrong = known.rows.filter((r) => r.wrong).length;
  if (known.rows.length >= NAME_CHECK_MIN && wrong / known.rows.length > NAME_CHECK_MAX_WRONG) return 0;

  const contradicted = new Set(known.rows.filter((r) => r.blizzard_disagrees).map((r) => Number(r.id)));
  const usable: ItemNameReport[] = names.filter((n) => !contradicted.has(n.id));
  await report(tx, "item", userId, usable);
  await report(tx, "suffix", userId, summary.suffixNames.map((s) => ({ ...s, quality: null })));

  const added = await tx.execute(sql`
    WITH best AS (${winners("item", column(usable, (n) => n.id))}),
    named AS (
      INSERT INTO auctions.items (id, name, quality) SELECT ref_id, name, quality FROM best
      ON CONFLICT (id) DO NOTHING RETURNING id
    ), changed AS (
      UPDATE auctions.items i SET name = b.name, quality = coalesce(b.quality, i.quality), updated_at = now()
        FROM best b WHERE i.id = b.ref_id AND b.votes >= 2 AND i.name <> b.name
    )
    SELECT count(*)::int AS added FROM named`);

  return Number(added.rows[0]!.added);
}

/**
 * Gives every variant with one of these suffixes the suffix's name: the one in
 * use, else the best report, and the best report over the one in use once two
 * people agree on it. The scan's new variants are named this way too.
 */
async function nameSuffixes(tx: Tx, rows: readonly ScanRow[]): Promise<void> {
  const ids = sql.param([...new Set(rows.map((r) => r.suffixId))].filter((id) => id > 0));
  // MATERIALIZED: inlined, the lookup would run again for every variant.
  await tx.execute(sql`
    WITH best AS MATERIALIZED (${winners("suffix", ids)}),
    known AS MATERIALIZED (
      SELECT suffix_id, max(suffix_name) AS name FROM auctions.item_variants
       WHERE suffix_name IS NOT NULL AND suffix_id = ANY (${ids}::int[]) GROUP BY suffix_id
    ), final AS MATERIALIZED (
      SELECT ids.id, CASE WHEN k.name IS NULL OR b.votes >= 2 THEN coalesce(b.name, k.name) ELSE k.name END AS name
        FROM unnest(${ids}::int[]) AS ids (id)
        LEFT JOIN known k ON k.suffix_id = ids.id
        LEFT JOIN best b ON b.ref_id = ids.id
    )
    UPDATE auctions.item_variants v SET suffix_name = f.name
      FROM final f WHERE v.suffix_id = f.id AND f.name IS NOT NULL AND v.suffix_name IS DISTINCT FROM f.name`);
}

async function report(tx: Tx, kind: "item" | "suffix", userId: string, names: readonly ItemNameReport[]): Promise<void> {
  await tx.execute(sql`
    INSERT INTO auctions.name_reports AS old (kind, ref_id, user_id, name, quality)
    SELECT ${kind}, r.id, ${userId}::uuid, r.name, r.quality
      FROM unnest(${column(names, (n) => n.id)}::int[], ${column(names, (n) => n.name)}::text[],
                  ${column(names, (n) => n.quality)}::smallint[]) AS r (id, name, quality)
    ON CONFLICT (kind, ref_id, user_id) DO UPDATE
       SET name = excluded.name, quality = excluded.quality, reported_at = now()
     WHERE old.name <> excluded.name OR old.quality IS DISTINCT FROM excluded.quality`);
}

/** Per id: the name most people report, the oldest on a tie. `ids` is an int[] expression. */
function winners(kind: "item" | "suffix", ids: ReturnType<typeof sql> | ReturnType<typeof sql.param>) {
  return sql`
    SELECT DISTINCT ON (ref_id) ref_id, name, votes, quality FROM (
      SELECT ref_id, name, count(*)::int AS votes, min(reported_at) AS first_at,
             (array_agg(quality ORDER BY reported_at) FILTER (WHERE quality IS NOT NULL))[1] AS quality
        FROM auctions.name_reports WHERE kind = ${kind} AND ref_id = ANY (${ids}::int[])
       GROUP BY ref_id, name
    ) votes ORDER BY ref_id, votes DESC, first_at, name`;
}

/** Deletes a scan with its prices, and its market when nothing else is in it. */
export async function deleteScan(tx: Tx, scanId: number): Promise<void> {
  const gone = await tx.execute(sql`DELETE FROM auctions.scans WHERE id = ${scanId} RETURNING market_id`);
  const marketId = gone.rows[0]?.market_id;
  if (marketId === undefined) return;
  await tx.execute(sql`
    DELETE FROM auctions.markets m WHERE m.id = ${Number(marketId)}
       AND NOT EXISTS (SELECT 1 FROM auctions.scans s WHERE s.market_id = m.id)
       AND NOT EXISTS (SELECT 1 FROM auctions.api_snapshots a WHERE a.market_id = m.id)`);
}

/** Withdraws everything a person's uploads said about names. */
export async function withdrawNames(tx: Tx, userId: string): Promise<number> {
  const gone = await tx.execute(sql`
    WITH gone AS (DELETE FROM auctions.name_reports WHERE user_id = ${userId} RETURNING kind, ref_id, name)
    SELECT coalesce(json_agg(gone), '[]') AS list FROM gone`);
  const list = gone.rows[0]!.list as { kind: "item" | "suffix"; ref_id: number; name: string }[];
  const items = list.filter((g) => g.kind === "item");
  const suffixes = list.filter((g) => g.kind === "suffix");
  // A name only this person gave goes; the best remaining report takes its place.
  await tx.execute(sql`
    WITH gone AS (SELECT * FROM unnest(${column(items, (g) => g.ref_id)}::int[], ${column(items, (g) => g.name)}::text[]) AS g (id, name)),
    orphans AS (
      SELECT i.id FROM auctions.items i JOIN gone g ON g.id = i.id AND g.name = i.name
       WHERE NOT EXISTS (SELECT 1 FROM auctions.name_reports r WHERE r.kind = 'item' AND r.ref_id = i.id AND r.name = i.name)
    ), best AS (${winners("item", sql`(SELECT array_agg(id) FROM orphans)`)}),
    renamed AS (
      UPDATE auctions.items i SET name = b.name, quality = b.quality, updated_at = now() FROM best b WHERE i.id = b.ref_id
    )
    DELETE FROM auctions.items i USING orphans o WHERE i.id = o.id AND NOT EXISTS (SELECT 1 FROM best b WHERE b.ref_id = o.id)`);
  await tx.execute(sql`
    WITH gone AS (SELECT * FROM unnest(${column(suffixes, (g) => g.ref_id)}::int[], ${column(suffixes, (g) => g.name)}::text[]) AS g (id, name)),
    best AS (${winners("suffix", sql`(SELECT array_agg(id) FROM gone)`)})
    UPDATE auctions.item_variants v SET suffix_name = b.name
      FROM gone g LEFT JOIN best b ON b.ref_id = g.id
     WHERE v.suffix_id = g.id AND v.suffix_name = g.name AND b.name IS DISTINCT FROM g.name`);
  return items.length;
}
