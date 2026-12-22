import { sql } from "drizzle-orm";
import type { Database } from "@wow/db";
import { PRICE_LEVEL_LIMITS } from "./price-levels.js";

/**
 * Names of items by id, for a section whose own data has none: from uploads
 * first, then Blizzard's live name, as the item pages do. Unnamed items are
 * absent. At most 500 a call.
 */
export async function getItemNames(db: Pick<Database, "execute">, itemIds: readonly number[]): Promise<Map<number, { name: string; quality: number | null }>> {
  const ids = [...new Set(itemIds)].slice(0, PRICE_LEVEL_LIMITS.itemIds);
  if (ids.length === 0) return new Map();
  const result = await db.execute(sql`
    SELECT coalesce(i.id, n.item_id) AS id, coalesce(i.name, n.name) AS name, coalesce(i.quality, n.quality) AS quality
      FROM (SELECT * FROM auctions.items WHERE id IN ${ids}) i
      FULL JOIN (SELECT * FROM auctions.live_api_item_names WHERE item_id IN ${ids} AND found) n ON n.item_id = i.id`);
  return new Map(result.rows.map((r) => [Number(r.id), { name: String(r.name), quality: r.quality === null ? null : Number(r.quality) }]));
}
