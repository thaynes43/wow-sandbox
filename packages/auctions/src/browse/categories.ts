import { sql } from "drizzle-orm";
import type { Database } from "@wow/db";

// Categories as the in-game auction house groups things: Blizzard's item class
// and subclass, from the item details the feed stores (ADR-005). Details arrive
// gradually and about a third of items never get any, so a list must work
// without them.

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

/** The categories with something listed in the market's newest data. Empty while no item details exist. */
export async function listAuctionCategories(
  db: Database,
  marketId: number,
): Promise<{ categories: AuctionCategory[]; uncategorized: number }> {
  const result = await db.execute(sql`
    SELECT d.item_class_id AS class_id, max(d.item_class) AS class, d.item_subclass_id AS subclass_id,
           max(d.item_subclass) AS subclass, count(*)::int AS items
      FROM auctions.live_api_item_totals t
      LEFT JOIN auctions.live_api_item_details d ON d.item_id = t.item_id
     WHERE t.market_id = ${marketId}
     GROUP BY d.item_class_id, d.item_subclass_id
     ORDER BY d.item_class_id, d.item_subclass_id
     LIMIT 500`);
  const categories = new Map<number, AuctionCategory>();
  let uncategorized = 0;
  for (const row of result.rows) {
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
