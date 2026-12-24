import { sql } from "drizzle-orm";
import type { Database } from "@wow/db";
import { itemFact, joinItemFacts, type NamedBy } from "./item-facts.js";

// The little that is known about an item Blizzard has no record of: its name
// and quality, what kind of thing it is, where it is worn and its levels, by
// the one rule for item facts (item-facts.ts, ADR-011).

export interface KnownItem {
  id: number;
  /** Null when nobody can name it. */
  name: string | null;
  quality: number | null;
  /** Where it is worn, as the game words it: "Feet". */
  slot?: string;
  /** The kind the game shows beside the slot: "Cloth". */
  type?: string;
  /** For something that is not worn, where the auction house puts it: "Recipe: Tailoring". */
  category?: string;
  itemLevel?: number;
  requiredLevel?: number;
  /** Who names it; the levels come from there too. Null without a name. */
  namedBy: NamedBy | null;
}

/** Slot codes in the game's words. The ones Blizzard's records have were compared with them (ADR-011). */
const SLOT_WORDS: Record<string, string> = {
  HEAD: "Head",
  NECK: "Neck",
  SHOULDER: "Shoulder",
  BODY: "Shirt",
  CHEST: "Chest",
  ROBE: "Chest",
  WAIST: "Waist",
  LEGS: "Legs",
  FEET: "Feet",
  WRIST: "Wrist",
  HAND: "Hands",
  FINGER: "Finger",
  TRINKET: "Trinket",
  WEAPON: "One-Hand",
  WEAPONMAINHAND: "Main Hand",
  WEAPONOFFHAND: "Off Hand",
  TWOHWEAPON: "Two-Hand",
  SHIELD: "Off Hand",
  HOLDABLE: "Held In Off-hand",
  RANGED: "Ranged",
  RANGEDRIGHT: "Ranged",
  THROWN: "Thrown",
  AMMO: "Ammo",
  CLOAK: "Back",
  BAG: "Bag",
  QUIVER: "Quiver",
  TABARD: "Tabard",
  RELIC: "Relic",
};

/** Where something with this slot code is worn, in the game's words: "FINGER" is "Finger". */
export const slotWord = (code: string): string | null => SLOT_WORDS[code] ?? null;

/** What is known about an item, or null when not even its category is. */
export async function findKnownItem(db: Database, itemId: number): Promise<KnownItem | null> {
  if (!Number.isSafeInteger(itemId) || itemId <= 0 || itemId > 2_147_483_647) return null;
  const result = await db.execute(sql`
    SELECT ${itemFact.name} AS name, ${itemFact.namedBy} AS named_by, ${itemFact.quality} AS quality, ${itemFact.class} AS class,
           ${itemFact.subclass} AS subclass, ${itemFact.subclassHidden} AS subclass_hidden, ${itemFact.slot} AS slot,
           ${itemFact.itemLevel} AS item_level, ${itemFact.requiredLevel} AS required_level
      FROM (SELECT ${itemId}::int AS id) q ${joinItemFacts(sql`q.id`)}`);
  const f = result.rows[0] ?? {};
  const text = (value: unknown) => (typeof value === "string" ? value : null);
  const [name, className, subclass, code] = [text(f.name), text(f.class), text(f.subclass), text(f.slot)];
  if (name === null && className === null) return null;

  const slot = code === null ? undefined : SLOT_WORDS[code];
  // As in the game: a cloak does not say it is cloth, a ring not that it is "Miscellaneous".
  const type = slot && subclass !== null && f.subclass_hidden !== true && code !== "CLOAK" ? subclass : undefined;
  const category = slot || className === null ? undefined : subclass === null || subclass === className ? className : `${className}: ${subclass}`;
  // Nearly everything without a real level says 1.
  const level = (value: unknown) => (Number(value) > 1 ? Number(value) : undefined);
  const known: KnownItem = {
    id: itemId,
    name,
    quality: f.quality === null || f.quality === undefined ? null : Number(f.quality),
    slot,
    type,
    category,
    itemLevel: level(f.item_level),
    requiredLevel: level(f.required_level),
    namedBy: text(f.named_by) as NamedBy | null,
  };
  return Object.fromEntries(Object.entries(known).filter(([, v]) => v !== undefined)) as unknown as KnownItem;
}
