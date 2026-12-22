import { sql } from "drizzle-orm";
import type { Database } from "@wow/db";
import { itemFact, joinItemFacts } from "./item-facts.js";
import { PRICE_LEVEL_LIMITS } from "./price-levels.js";

/**
 * Names of items by id, for a section whose own data has none, by the one rule
 * for item names (item-facts.ts). Unnamed items are absent. At most 500 a call.
 */
export async function getItemNames(db: Pick<Database, "execute">, itemIds: readonly number[]): Promise<Map<number, { name: string; quality: number | null }>> {
  const ids = [...new Set(itemIds)].slice(0, PRICE_LEVEL_LIMITS.itemIds);
  if (ids.length === 0) return new Map();
  const result = await db.execute(sql`
    SELECT q.id, ${itemFact.name} AS name, ${itemFact.quality} AS quality
      FROM unnest(${sql.param(ids)}::int[]) AS q (id) ${joinItemFacts(sql`q.id`)}
     WHERE ${itemFact.name} IS NOT NULL`);
  return new Map(result.rows.map((r) => [Number(r.id), { name: String(r.name), quality: r.quality === null ? null : Number(r.quality) }]));
}
