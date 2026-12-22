import { sql } from "drizzle-orm";
import type { Database } from "@wow/db";
import { DETAILS_VERSION } from "../details.js";
import type { LevelRow } from "../feed/summarize.js";
import { toUsualPrice, usualPrices, type UsualPrice } from "../usual-prices.js";
import { DEAL_KINDS, findDeal, type Deal, type DealKind } from "./rule.js";

// Finds the deals in a new snapshot and stores them (ADR-010). The feed calls
// it after the snapshot is in, in a transaction of its own: when it fails, the
// prices stay and only the deals are missing until the next hour.

/** First key of the per-market advisory lock, so two runs cannot both leave deals. */
const DEALS_LOCK = 7320;
const INSERT_CHUNK = 1000;

export type DealCounts = Record<DealKind, number>;

export interface BuildInput {
  /** Must be the market's newest snapshot. */
  snapshotId: number;
  /** The snapshot's price levels, in any order, with how many auctions stand at each. */
  levels: readonly LevelRow[];
  /** What vendors ask for the goods they always sell, by item. The caller knows them; this package does not. */
  vendorSells?: ReadonlyMap<number, number>;
}

/** Replaces the market's deals with those of the snapshot. Null when a newer snapshot is already there. */
export async function buildDeals(db: Database, input: BuildInput): Promise<DealCounts | null> {
  return db.transaction(async (tx) => {
    const head = await tx.execute(sql`
      SELECT s.market_id, s.fetched_at, s.expires_at, pg_advisory_xact_lock(${DEALS_LOCK}, s.market_id)
        FROM auctions.live_api_snapshots s WHERE s.id = ${input.snapshotId}`);
    const snapshot = head.rows[0];
    if (!snapshot) return null;
    const marketId = Number(snapshot.market_id);
    const newest = await tx.execute(sql`
      SELECT id FROM auctions.live_api_snapshots WHERE market_id = ${marketId} ORDER BY fetched_at DESC, id DESC LIMIT 1`);
    if (Number(newest.rows[0]?.id) !== input.snapshotId) return null;
    const fetchedAt = new Date(snapshot.fetched_at as string);
    const expiresAt = new Date(snapshot.expires_at as string);

    const usual = new Map<string, UsualPrice & { expiresAt: Date | null }>();
    for (const row of (await tx.execute(usualPrices({ marketId }))).rows) {
      usual.set(`${row.item_id}.${row.suffix_id}`, { ...toUsualPrice(row), expiresAt: row.expires_at ? new Date(row.expires_at as string) : null });
    }
    // A vendor pays the same for every variant: the bonus id is a suffix, not another item level.
    const vendorPays = new Map<number, { copper: number; expiresAt: Date }>();
    const sells = await tx.execute(sql`
      SELECT item_id, details ->> 'sell' AS sell, expires_at FROM auctions.live_api_item_details
       WHERE details_version = ${DETAILS_VERSION} AND details ? 'sell'`);
    for (const row of sells.rows) vendorPays.set(Number(row.item_id), { copper: Number(row.sell), expiresAt: new Date(row.expires_at as string) });

    const variants = new Map<string, LevelRow[]>();
    for (const level of input.levels) {
      const key = `${level.itemId}.${level.suffixId}`;
      const levels = variants.get(key);
      if (levels) levels.push(level);
      else variants.set(key, [level]);
    }

    const counts = Object.fromEntries(DEAL_KINDS.map((kind) => [kind, 0])) as DealCounts;
    const rows: { deal: Deal; itemId: number; suffixId: number; usual: UsualPrice | undefined; vendorPays: number | null; expiresAt: Date }[] = [];
    for (const [key, levels] of variants) {
      const { itemId, suffixId } = levels[0]!;
      const known = usual.get(key);
      const vendor = vendorPays.get(itemId);
      levels.sort((a, b) => a.unitPrice - b.unitPrice);
      const deal = findDeal({ levels, usual: known, vendorPays: vendor?.copper, vendorSells: input.vendorSells?.get(itemId) });
      if (!deal) continue;
      counts[deal.kind]++;
      // It rests on all of these, so it goes when the first of them does.
      const until = [expiresAt, known?.expiresAt, vendor?.expiresAt].filter((d) => d instanceof Date).map((d) => d.getTime());
      rows.push({
        deal,
        itemId,
        suffixId,
        usual: known,
        vendorPays: vendor && deal.cost < vendor.copper * deal.units ? vendor.copper : null,
        expiresAt: new Date(Math.min(...until)),
      });
    }

    await tx.execute(sql`DELETE FROM auctions.api_deals WHERE market_id = ${marketId}`);
    for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
      await tx.execute(sql`
        INSERT INTO auctions.api_deals
          (snapshot_id, market_id, fetched_at, expires_at, item_id, suffix_id, kind, from_unit_price, to_unit_price,
           units, auctions, cost, worth, gain, off_percent, usual_unit_price, usual_days, vendor_unit_price)
        VALUES ${sql.join(
          rows.slice(i, i + INSERT_CHUNK).map(
            ({ deal: d, ...r }) => sql`(${input.snapshotId}, ${marketId}, ${fetchedAt}, ${r.expiresAt}, ${r.itemId}, ${r.suffixId}, ${d.kind},
              ${d.from}, ${d.upTo}, ${d.units}, ${d.auctions}, ${d.cost}, ${d.worth}, ${d.gain}, ${d.off},
              ${r.usual?.unitPrice ?? null}, ${r.usual?.days ?? 0}, ${r.vendorPays})`,
          ),
          sql`, `,
        )}`);
    }
    return counts;
  });
}
