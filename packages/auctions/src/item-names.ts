import { sql } from "drizzle-orm";
import type { Database } from "@wow/db";
import { itemFact, joinItemFacts, suffixName, type NamedBy } from "./item-facts.js";
import { PRICE_LEVEL_LIMITS } from "./price-levels.js";

/**
 * Names of items by id, for a section whose own data has none, by the one rule
 * for item names (item-facts.ts). Unnamed items are absent. At most 500 a call.
 */
export async function getItemNames(db: Pick<Database, "execute">, itemIds: readonly number[]): Promise<Map<number, { name: string; namedBy: NamedBy; quality: number | null }>> {
  const ids = [...new Set(itemIds)].slice(0, PRICE_LEVEL_LIMITS.itemIds);
  if (ids.length === 0) return new Map();
  const result = await db.execute(sql`
    SELECT q.id, ${itemFact.name} AS name, ${itemFact.namedBy} AS named_by, ${itemFact.quality} AS quality
      FROM unnest(${sql.param(ids)}::int[]) AS q (id) ${joinItemFacts(sql`q.id`)}
     WHERE ${itemFact.name} IS NOT NULL`);
  return new Map(result.rows.map((r) => [Number(r.id), { name: String(r.name), namedBy: r.named_by as NamedBy, quality: r.quality === null ? null : Number(r.quality) }]));
}

/** What random suffixes are called, by suffix id. Those nobody can name are absent. At most 500 a call. */
export async function getSuffixNames(db: Pick<Database, "execute">, suffixIds: readonly number[]): Promise<Map<number, string>> {
  const ids = [...new Set(suffixIds)].filter((id) => id !== 0).slice(0, PRICE_LEVEL_LIMITS.itemIds);
  if (ids.length === 0) return new Map();
  const result = await db.execute(sql`SELECT q.id, ${suffixName(sql`q.id`)} AS name FROM unnest(${sql.param(ids)}::int[]) AS q (id)`);
  return new Map(result.rows.flatMap((r) => (r.name === null ? [] : [[Number(r.id), String(r.name)] as const])));
}
