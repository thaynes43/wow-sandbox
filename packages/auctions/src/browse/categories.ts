import { sql } from "drizzle-orm";
import type { Database } from "@wow/db";
import { itemFact, joinItemFacts } from "../item-facts.js";

// Categories as the in-game auction house groups things: item class and
// subclass, from Blizzard's record or the game's own tables (ADR-011). An item
// newer than both has none, so a list must work without them.

export interface AuctionCategory {
  classId: number;
  name: string;
  /** Listed items in it. */
  items: number;
  subcategories: { subclassId: number; name: string; items: number }[];
}

/** The order of the in-game auction house's list; classes it does not name follow. */
const CLASS_ORDER = [2, 4, 1, 0, 7, 9, 6, 11, 5, 15, 12, 13];

/** Blizzard calls one-handed and two-handed weapons the same: "Axe" is both 0 and 1. */
const HANDS: Record<number, string> = { 0: "One-Handed", 1: "Two-Handed", 4: "One-Handed", 5: "Two-Handed", 7: "One-Handed", 8: "Two-Handed" };

export function subcategoryName(classId: number, subclassId: number, name: string): string {
  const hands = classId === 2 ? HANDS[subclassId] : undefined;
  return hands && !/hand/i.test(name) ? `${hands} ${name}` : name;
}

/** The categories with something listed in the market's newest data. */
export async function listAuctionCategories(
  db: Database,
  marketId: number,
): Promise<{ categories: AuctionCategory[]; uncategorized: number }> {
  const result = await db.execute(sql`
    SELECT f.class_id, max(f.class) AS class, f.subclass_id, max(f.subclass) AS subclass, count(*)::int AS items FROM (
      SELECT ${itemFact.classId} AS class_id, ${itemFact.class} AS class, ${itemFact.subclassId} AS subclass_id, ${itemFact.subclass} AS subclass
        FROM auctions.live_api_item_totals t ${joinItemFacts(sql`t.item_id`)}
       WHERE t.market_id = ${marketId}
    ) f
     GROUP BY f.class_id, f.subclass_id
     ORDER BY f.class_id, f.subclass_id
     LIMIT 500`);
  return groupCategories(result.rows);
}

/** Every category the game has, whether or not anything in it is listed. Empty until the item lists are loaded. */
export async function listGameCategories(db: Database): Promise<AuctionCategory[]> {
  const result = await db.execute(sql`
    SELECT class_id, class, subclass_id, subclass, 0 AS items FROM auctions.game_item_categories ORDER BY class_id, subclass_id LIMIT 500`);
  return groupCategories(result.rows).categories;
}

/** Rows of class_id, class, subclass_id, subclass and items as the list people pick from. */
export function groupCategories(rows: Record<string, unknown>[]): { categories: AuctionCategory[]; uncategorized: number } {
  const categories = new Map<number, AuctionCategory>();
  let uncategorized = 0;
  for (const row of rows) {
    const items = Number(row.items);
    if (row.class_id === null || typeof row.class !== "string") {
      uncategorized += items;
      continue;
    }
    const classId = Number(row.class_id);
    let category = categories.get(classId);
    if (!category) categories.set(classId, (category = { classId, name: row.class, items: 0, subcategories: [] }));
    category.items += items;
    if (row.subclass_id !== null && typeof row.subclass === "string") {
      const subclassId = Number(row.subclass_id);
      category.subcategories.push({ subclassId, name: subcategoryName(classId, subclassId, row.subclass), items });
    }
  }
  const rank = (id: number) => (CLASS_ORDER.includes(id) ? CLASS_ORDER.indexOf(id) : CLASS_ORDER.length);
  const list = [...categories.values()].sort((a, b) => rank(a.classId) - rank(b.classId) || a.classId - b.classId);
  for (const c of list) c.subcategories.sort((a, b) => a.name.localeCompare(b.name));
  return { categories: list, uncategorized };
}
