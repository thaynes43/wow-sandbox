import { sql, type SQL } from "drizzle-orm";

// THE RULE for what an item is called and what it is (ADR-011). Each fact comes
// from the first of these that has it:
//   1. a name we own from uploads (auctions.items)
//   2. Blizzard's record, while it is live
//   3. the game's own tables      } auctions.game_items, `named_by` says which
//   4. AllTheThings               }
// Every query that names items uses this, so the order lives here alone:
//
//   sql`SELECT ${itemFact.name} AS name FROM listed l ${joinItemFacts(sql`l.item_id`)}`
//
// The joins are left joins on primary keys: they never drop or repeat a row,
// and every fact is NULL for an item nobody knows. It is a fragment and not a
// database function because Postgres would run a function once per item, which
// made the auction browser's first page twice as slow.

/** Who an item's name is from: uploads, Blizzard's API, the game's own tables or AllTheThings. */
export type NamedBy = "upload" | "blizzard" | "game" | "allthethings";

/** The joins behind `itemFact`. `itemId` is a column of the query around it. Use it once per query level. */
export const joinItemFacts = (itemId: SQL): SQL => sql`
  LEFT JOIN auctions.items fact_own ON fact_own.id = ${itemId}
  LEFT JOIN auctions.live_api_item_names fact_name ON fact_name.item_id = ${itemId} AND fact_name.found
  LEFT JOIN auctions.live_api_item_details fact_record ON fact_record.item_id = ${itemId}
  LEFT JOIN auctions.game_items fact_game ON fact_game.item_id = ${itemId}
  LEFT JOIN auctions.game_item_categories fact_kind
    ON fact_kind.class_id = coalesce(fact_record.item_class_id, fact_game.class_id)
   AND fact_kind.subclass_id = coalesce(fact_record.item_subclass_id, fact_game.subclass_id)`;

export const itemFact = {
  name: sql`coalesce(fact_own.name, fact_name.name, fact_game.name)`,
  namedBy: sql`CASE WHEN fact_own.name IS NOT NULL THEN 'upload' WHEN fact_name.name IS NOT NULL THEN 'blizzard' ELSE fact_game.named_by END`,
  quality: sql`coalesce(fact_own.quality, fact_name.quality, fact_game.quality)`,
  classId: sql`coalesce(fact_record.item_class_id, fact_game.class_id)`,
  class: sql`coalesce(fact_kind.class, fact_record.item_class)`,
  subclassId: sql`coalesce(fact_record.item_subclass_id, fact_game.subclass_id)`,
  subclass: sql`coalesce(fact_kind.subclass, fact_record.item_subclass)`,
  /** The game leaves the subclass out of the tooltip. */
  subclassHidden: sql`fact_kind.hidden`,
  /** Blizzard's code for where it is worn. */
  slot: sql`coalesce(fact_record.inventory_type, fact_game.inventory_type)`,
  itemLevel: sql`coalesce(fact_record.item_level, fact_game.item_level)`,
  // A record that names no level means the item needs none.
  requiredLevel: sql`CASE WHEN fact_record.item_id IS NOT NULL THEN coalesce(fact_record.required_level, 0) ELSE fact_game.required_level END`,
} as const;

/**
 * THE RULE for what a random suffix is called: the game's name for its bonus
 * id, else what uploads call it on any item. NULL for no suffix and for one
 * nobody knows. A lookup per row, so apply it to a page of rows, not a list.
 * The aliases are long so that they cannot hide the caller's.
 */
export const suffixName = (suffixId: SQL): SQL => sql`coalesce(
  (SELECT fact_suffix.name FROM auctions.game_suffixes fact_suffix WHERE fact_suffix.suffix_id = ${suffixId}),
  (SELECT max(fact_variant.suffix_name) FROM auctions.item_variants fact_variant
    WHERE fact_variant.suffix_id = ${suffixId} AND fact_variant.suffix_name IS NOT NULL))`;
