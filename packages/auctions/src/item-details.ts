import { sql } from "drizzle-orm";
import type { Database } from "@wow/db";
import { DETAILS_VERSION, type ItemDetails } from "./details.js";
import { findKnownItem, type KnownItem } from "./known-item.js";

// Read model for what items do (ADR-005). Details are Blizzard's data, so they
// are read only through the live views, and whoever shows them names Blizzard
// as the source. Without a record, what else is known comes along (ADR-011).

export const ITEM_DETAILS_LIMIT = 1000;

/** Details, null when Blizzard has no record of the item, undefined when the feed has not looked it up yet. */
export type MaybeDetails = ItemDetails | null | undefined;

export type ItemDetailsResult =
  | { status: "found"; details: ItemDetails }
  /** `known` is what other sources say: a name, a category, levels. Null when nothing is. */
  | { status: "no_record" | "not_yet"; known: KnownItem | null };

/** What is known about the given items, by id. At most ITEM_DETAILS_LIMIT are read. */
export async function getItemDetails(db: Database, itemIds: readonly number[]): Promise<Map<number, ItemDetails | null>> {
  const ids = [...new Set(itemIds)].filter((id) => Number.isSafeInteger(id) && id > 0 && id <= 2_147_483_647).slice(0, ITEM_DETAILS_LIMIT);
  if (ids.length === 0) return new Map();
  const result = await db.execute(sql`
    SELECT n.item_id, d.details
      FROM auctions.live_api_item_names n
      LEFT JOIN auctions.live_api_item_details d ON d.item_id = n.item_id AND d.details_version = ${DETAILS_VERSION}
     WHERE n.item_id IN ${ids} AND (NOT n.found OR d.item_id IS NOT NULL)`);
  return new Map(result.rows.map((row) => [Number(row.item_id), (row.details as ItemDetails | null) ?? null]));
}

/** Whether Blizzard has a record: yes, no, or nobody has asked yet. */
export function recordStatus(details: MaybeDetails): ItemDetailsResult["status"] {
  return details ? "found" : details === null ? "no_record" : "not_yet";
}

/** One item's details, or why there are none and what is known instead. */
export async function findItemDetails(db: Database, itemId: number): Promise<ItemDetailsResult> {
  const details = (await getItemDetails(db, [itemId])).get(itemId);
  if (details) return { status: "found", details };
  return { status: details === null ? "no_record" : "not_yet", known: await findKnownItem(db, itemId) };
}
