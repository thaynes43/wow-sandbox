import type { AttItem } from "./att-items.js";

// Puts together what the game's tables and AllTheThings say about every item
// (ADR-011). The game's tables win wherever they have the item.

export const ITEM_TABLES = ["Item", "ItemSparse", "ItemClass", "ItemSubClass", "ItemBonus", "ItemNameDescription"] as const;
export type ItemTables = Record<(typeof ITEM_TABLES)[number], Record<string, string>[]>;

export type NamedBy = "game" | "allthethings";

export interface GameItem {
  id: number;
  name: string | null;
  quality: number | null;
  classId: number;
  subclassId: number;
  slot: string;
  itemLevel: number | null;
  requiredLevel: number | null;
  namedBy: NamedBy | null;
}

export interface GameCategory {
  classId: number;
  className: string;
  subclassId: number;
  subclassName: string;
  hidden: boolean;
}

export interface GameSuffix {
  id: number;
  name: string;
}

/** An item both sources have, where they say different things. The game's value is used. */
export interface Disagreement {
  id: number;
  name: string;
  what: "name" | "quality" | "item level" | "required level" | "category or slot";
  game: string;
  att: string;
}

export interface GameItems {
  items: GameItem[];
  categories: GameCategory[];
  suffixes: GameSuffix[];
  disagreements: Disagreement[];
}

/** The game's slot numbers as Blizzard's API spells them. */
export const SLOTS = [
  "NON_EQUIP",
  "HEAD",
  "NECK",
  "SHOULDER",
  "BODY",
  "CHEST",
  "WAIST",
  "LEGS",
  "FEET",
  "WRIST",
  "HAND",
  "FINGER",
  "TRINKET",
  "WEAPON",
  "SHIELD",
  "RANGED",
  "CLOAK",
  "TWOHWEAPON",
  "BAG",
  "TABARD",
  "ROBE",
  "WEAPONMAINHAND",
  "WEAPONOFFHAND",
  "HOLDABLE",
  "AMMO",
  "THROWN",
  "RANGEDRIGHT",
  "QUIVER",
  "RELIC",
] as const;

const BONUS_NAME_SUFFIX = "5";
const HIDDEN_IN_TOOLTIP = 1;

function text(row: Record<string, string>, column: string): string {
  const value = row[column];
  if (value === undefined) throw new Error(`The game's tables no longer have the column ${column}`);
  return value.replace(/\s+/g, " ").trim();
}
const number = (row: Record<string, string>, column: string): number => {
  const value = Number(text(row, column));
  if (!Number.isInteger(value)) throw new Error(`${column} is not a whole number: ${row[column]}`);
  return value;
};

export function buildGameItems(t: ItemTables, att: ReadonlyMap<number, AttItem>): GameItems {
  const classes = new Map(t.ItemClass.map((r) => [number(r, "ClassID"), text(r, "ClassName_lang")]));
  const categories = t.ItemSubClass.flatMap((r): GameCategory[] => {
    const classId = number(r, "ClassID");
    const subclassId = number(r, "SubClassID");
    const className = classes.get(classId);
    // -1 is a placeholder for new items, not a category.
    if (!className || subclassId < 0) return [];
    const subclassName = text(r, "DisplayName_lang");
    if (!subclassName) return [];
    return [{ classId, className, subclassId, subclassName, hidden: (number(r, "DisplayFlags") & HIDDEN_IN_TOOLTIP) !== 0 }];
  });

  const described = new Map(t.ItemSparse.map((r) => [number(r, "ID"), r]));
  const disagreements: Disagreement[] = [];
  const items = t.Item.map((r): GameItem => {
    const id = number(r, "ID");
    const slot = number(r, "InventoryType");
    const code = SLOTS[slot];
    if (!code) throw new Error(`Item ${id} has slot ${slot}, which Blizzard's API has no name for here. Add it to SLOTS.`);
    const base = { id, classId: number(r, "ClassID"), subclassId: number(r, "SubclassID"), slot: code };
    const own = described.get(id);
    const other = att.get(id);
    const name = own ? text(own, "Display_lang") : "";
    if (own && name) {
      const item = { ...base, name, quality: number(own, "OverallQualityID"), itemLevel: number(own, "ItemLevel"), requiredLevel: number(own, "RequiredLevel"), namedBy: "game" as const };
      if (other) disagreements.push(...compare(item, other, slot));
      return item;
    }
    if (!other) return { ...base, name: null, quality: null, itemLevel: null, requiredLevel: null, namedBy: null };
    if (!sameCategory(base, other, slot)) disagreements.push(categoryDisagreement(id, other.name, base, other, slot));
    // The list leaves out levels 0 and 1. As a need that is none; as an item level it says nothing.
    return { ...base, name: other.name, quality: other.quality, itemLevel: other.itemLevel, requiredLevel: other.requiredLevel ?? 0, namedBy: "allthethings" };
  });

  // A class without named subclasses, such as the WoW Token's, goes by its own name.
  const listed = new Set(categories.map((c) => `${c.classId}.${c.subclassId}`));
  for (const { classId, subclassId } of items) {
    if (listed.has(`${classId}.${subclassId}`)) continue;
    const className = classes.get(classId);
    if (!className) throw new Error(`Items have class ${classId}, which the game's tables do not name`);
    listed.add(`${classId}.${subclassId}`);
    categories.push({ classId, className, subclassId, subclassName: className, hidden: true });
  }
  categories.sort((a, b) => a.classId - b.classId || a.subclassId - b.subclassId);

  return { items: items.sort((a, b) => a.id - b.id), categories, suffixes: readSuffixes(t), disagreements };
}

type Category = Pick<GameItem, "classId" | "subclassId">;
const sameCategory = (a: Category, b: AttItem, slot: number) => a.classId === b.classId && a.subclassId === b.subclassId && slot === b.slot;
const categoryDisagreement = (id: number, name: string, a: Category, b: AttItem, slot: number): Disagreement => ({
  id,
  name,
  what: "category or slot",
  game: `${a.classId}.${a.subclassId}, slot ${slot}`,
  att: `${b.classId}.${b.subclassId}, slot ${b.slot}`,
});

function compare(item: GameItem, other: AttItem, slot: number): Disagreement[] {
  const out: Disagreement[] = [];
  const add = (what: Disagreement["what"], game: string | number | null, att: string | number) => out.push({ id: item.id, name: item.name!, what, game: String(game), att: String(att) });
  if (other.name !== item.name) add("name", item.name, other.name);
  if (other.quality !== item.quality) add("quality", item.quality, other.quality);
  // Levels 0 and 1 are left out of the list, so a missing one disagrees only with a higher one.
  if ((other.itemLevel ?? 1) !== Math.max(1, item.itemLevel!)) add("item level", item.itemLevel, other.itemLevel ?? "none");
  if ((other.requiredLevel ?? 1) !== Math.max(1, item.requiredLevel!)) add("required level", item.requiredLevel, other.requiredLevel ?? "none");
  if (!sameCategory(item, other, slot)) out.push(categoryDisagreement(item.id, item.name!, item, other, slot));
  return out;
}

/** Bonus ids that add "of the Eagle" to a name. Other bonuses put a word before it or beside it. */
function readSuffixes(t: ItemTables): GameSuffix[] {
  const words = new Map(t.ItemNameDescription.map((r) => [text(r, "ID"), text(r, "Description_lang")]));
  const out = new Map<number, string>();
  for (const r of t.ItemBonus) {
    if (text(r, "Type") !== BONUS_NAME_SUFFIX) continue;
    const name = words.get(text(r, "Value_0"));
    if (!name || !/^of /i.test(name)) continue;
    const id = number(r, "ParentItemBonusListID");
    if (out.has(id) && out.get(id) !== name) throw new Error(`Bonus ${id} has two names: ${out.get(id)} and ${name}`);
    out.set(id, name);
  }
  return [...out].map(([id, name]) => ({ id, name })).sort((a, b) => a.id - b.id);
}
