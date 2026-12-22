import { sql } from "drizzle-orm";
import type { Database } from "@wow/db";
import { DETAILS_VERSION, type ItemDetails } from "./details.js";

// Read model for what items do (ADR-005). Blizzard's data, so it is read only
// through the live views, and whoever shows it names Blizzard as the source.

export const ITEM_DETAILS_LIMIT = 1000;

export type ItemDetailsResult =
  | { status: "found"; details: ItemDetails }
  /** Blizzard has no record of this item. */
  | { status: "no_record" }
  /** The feed has not looked it up yet. */
  | { status: "not_yet" };

/** Details of the given items, by id. Ids without details are left out; at most ITEM_DETAILS_LIMIT are read. */
export async function getItemDetails(db: Database, itemIds: readonly number[]): Promise<Map<number, ItemDetails>> {
  const ids = [...new Set(itemIds)].filter((id) => Number.isSafeInteger(id) && id > 0 && id <= 2_147_483_647).slice(0, ITEM_DETAILS_LIMIT);
  if (ids.length === 0) return new Map();
  const result = await db.execute(sql`
    SELECT item_id, details FROM auctions.live_api_item_details
     WHERE item_id IN ${ids} AND details_version = ${DETAILS_VERSION}`);
  return new Map(result.rows.map((row) => [Number(row.item_id), row.details as ItemDetails]));
}

/** One item's details, or why there are none. */
export async function findItemDetails(db: Database, itemId: number): Promise<ItemDetailsResult> {
  const details = (await getItemDetails(db, [itemId])).get(itemId);
  if (details) return { status: "found", details };
  if (!Number.isSafeInteger(itemId) || itemId <= 0 || itemId > 2_147_483_647) return { status: "no_record" };
  const missing = await db.execute(sql`SELECT 1 FROM auctions.live_api_item_names WHERE item_id = ${itemId} AND NOT found`);
  return { status: missing.rows.length > 0 ? "no_record" : "not_yet" };
}
