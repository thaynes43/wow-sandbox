import { sql } from "drizzle-orm";
import { getItemDetails, getSuffixNames, ITEM_FACTS, itemFact, joinItemFacts, toItemFacts, type ItemFacts, type MaybeDetails } from "@wow/auctions";
import type { Database } from "@wow/db";

// What the items people own are called and do. Names, quality, category and
// levels come by the one rule for item facts (ADR-011), what an item does from
// Blizzard's record (ADR-005), and enchants from the game's own table.

/** An item as a link names it: the same item with another enchant is another copy. */
export interface Copy {
  itemId: number;
  enchantId: number | null;
  gemIds: number[];
  bonusIds: number[];
  /** False when only the item is known: it may well have an enchant or a suffix. */
  linkKnown: boolean;
}

export interface Named {
  id: number;
  /** Null when nobody can name it. */
  name: string | null;
}

export interface GearItem extends ItemFacts {
  /** "of the Eagle", or null. */
  suffix: string | null;
  bonusIds: number[];
  /** False when only the item is known, not its enchant, gems and suffix. */
  linkKnown: boolean;
  itemLevel: number | null;
  /** Blizzard's code for where it is worn: "FINGER". */
  slotCode: string | null;
  enchant: Named | null;
  gems: Named[];
  /** What it does by Blizzard's record: without the enchant, the gems and the suffix. */
  details: MaybeDetails;
}

export const toCopy = (row: Record<string, unknown>): Copy => ({
  itemId: Number(row.item_id),
  enchantId: row.enchant_id === null ? null : Number(row.enchant_id),
  gemIds: row.gem_ids as number[],
  bonusIds: row.bonus_ids as number[],
  linkKnown: row.link_known === true,
});

/** The same for two copies nobody could tell apart by their links. */
export const copyKey = (c: Copy): string => [c.itemId, c.enchantId ?? "", c.gemIds.join(","), c.bonusIds.join(",")].join(":");

/** Describes these copies, in the same order. For a page of items or a set of gear. */
export async function describeItems(db: Database, copies: readonly Copy[]): Promise<GearItem[]> {
  if (copies.length === 0) return [];
  const ids = [...new Set(copies.flatMap((c) => [c.itemId, ...c.gemIds]))];
  const enchantIds = [...new Set(copies.flatMap((c) => c.enchantId ?? []))];
  const [facts, enchants, suffixes, details] = await Promise.all([
    db.execute(sql`
      SELECT q.id AS item_id, ${ITEM_FACTS}, ${itemFact.slot} AS slot, ${itemFact.itemLevel} AS item_level
        FROM unnest(${sql.param(ids)}::int[]) AS q (id) ${joinItemFacts(sql`q.id`)}`),
    db.execute(sql`SELECT enchant_id, name FROM gear.game_enchants WHERE enchant_id = ANY(${sql.param(enchantIds)}::int[])`),
    getSuffixNames(db, copies.flatMap((c) => c.bonusIds)),
    getItemDetails(db, copies.map((c) => c.itemId)),
  ]);
  const factOf = new Map(facts.rows.map((r) => [Number(r.item_id), r]));
  const enchantName = new Map(enchants.rows.map((r) => [Number(r.enchant_id), String(r.name)]));
  return copies.map((c) => {
    const row = factOf.get(c.itemId)!;
    // Nearly everything without a real level says 1.
    const level = Number(row.item_level) > 1 ? Number(row.item_level) : null;
    return {
      ...toItemFacts(row),
      suffix: c.bonusIds.map((id) => suffixes.get(id)).find((name) => name !== undefined) ?? null,
      bonusIds: c.bonusIds,
      linkKnown: c.linkKnown,
      itemLevel: level,
      slotCode: typeof row.slot === "string" && row.slot !== "NON_EQUIP" ? row.slot : null,
      enchant: c.enchantId === null ? null : { id: c.enchantId, name: enchantName.get(c.enchantId) ?? null },
      gems: c.gemIds.map((id) => ({ id, name: (factOf.get(id)?.name as string | null | undefined) ?? null })),
      details: details.get(c.itemId),
    };
  });
}
