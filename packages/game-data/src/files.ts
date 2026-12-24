import { formatReference, type ReferenceFile } from "@wow/db/reference";
import type { GameEnchant } from "./enchants.js";
import type { Version } from "./fetch.js";
import type { GameItem, GameItems } from "./items.js";

// The reference files (packages/db/reference), written from the built lists and
// read back to compare an import with the one before.

export const ITEMS_TABLE = "auctions.game_items";
export const CATEGORIES_TABLE = "auctions.game_item_categories";
export const SUFFIXES_TABLE = "auctions.game_suffixes";
export const ENCHANTS_TABLE = "gear.game_enchants";

const ITEM_COLUMNS = ["item_id", "name", "quality", "class_id", "subclass_id", "inventory_type", "item_level", "required_level", "named_by"];

export interface Sources {
  build: Version;
  att: Version;
}

const written = "Written by `pnpm --filter @wow/game-data import-items` (ADR-011). Do not edit by hand.";
const game = ({ build }: Sources) => `the game's own tables, Forever build ${build.id} of ${build.dated}, read through https://wago.tools/`;

export function formatFiles({ items, categories, suffixes }: GameItems, sources: Sources): Record<string, string> {
  const { att } = sources;
  return {
    [ITEMS_TABLE]: formatReference(
      [
        "World of Warcraft Forever's items.",
        written,
        `Category and slot, and everything named_by "game": ${game(sources)}`,
        `Name, quality and levels named_by "allthethings": https://github.com/ATTWoWAddon/AllTheThings, commit ${att.id} of ${att.dated}, MIT licence, see ALLTHETHINGS-LICENSE`,
      ],
      {
        columns: ITEM_COLUMNS,
        rows: items.map((i) => [i.id, i.name, i.quality, i.classId, i.subclassId, i.slot, i.itemLevel, i.requiredLevel, i.namedBy]),
      },
    ),
    [CATEGORIES_TABLE]: formatReference(["Item classes and subclasses.", written, `From ${game(sources)}`], {
      columns: ["class_id", "class", "subclass_id", "subclass", "hidden"],
      rows: categories.map((c) => [c.classId, c.className, c.subclassId, c.subclassName, c.hidden]),
    }),
    [SUFFIXES_TABLE]: formatReference(["Random suffixes by bonus id.", written, `From ${game(sources)}`], {
      columns: ["suffix_id", "name"],
      rows: suffixes.map((s) => [s.id, s.name]),
    }),
  };
}

export function formatEnchants(enchants: readonly GameEnchant[], sources: Sources): Record<string, string> {
  return {
    [ENCHANTS_TABLE]: formatReference(["Enchants by the number in an item link.", written.replace("ADR-011", "ADR-015"), `From ${game(sources)}`], {
      columns: ["enchant_id", "name"],
      rows: enchants.map((e) => [e.id, e.name]),
    }),
  };
}

const whole = (value: string | null) => (value === null ? null : Number(value));

export function readItems(file: ReferenceFile): GameItem[] {
  if (file.columns.join() !== ITEM_COLUMNS.join()) throw new Error(`The items file has other columns: ${file.columns.join(", ")}`);
  return file.rows.map(([id, name, quality, classId, subclassId, slot, itemLevel, requiredLevel, namedBy]) => ({
    id: Number(id),
    name: name!,
    quality: whole(quality!),
    classId: Number(classId),
    subclassId: Number(subclassId),
    slot: slot!,
    itemLevel: whole(itemLevel!),
    requiredLevel: whole(requiredLevel!),
    namedBy: namedBy as GameItem["namedBy"],
  }));
}
