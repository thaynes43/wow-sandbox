import type { LearnKind } from "../data/types.js";
import { parseCategories, type LuaTable, type LuaValue } from "./lua.js";

// Where a recipe is learned, from AllTheThings' Forever database (MIT). Its
// files nest things under where they come from: zone, "Vendors", the vendor,
// then the recipe. The closest telling ancestor decides.

/** The category files that can hold recipes. NeverImplemented and Unsorted say nothing about where. */
export const ATT_FILES = ["Professions", "Zones", "Instances", "WorldDrops", "ExpansionFeatures", "Craftables", "Holidays", "PVP", "WorldEvents"] as const;
export const ATT_SKILL_FILE = ".contrib/.db/forever/.config/exports/Skill Level Requirements.lua";

/** Its own header numbers (db/Camelot/NameDB.lua, HeaderConstants). */
const HEADERS: Record<number, LearnKind> = {
  [-45]: "quest", // Quests
  [-47]: "quest", // Rewards
  [-58]: "vendor", // Vendors
  [-22]: "vendor", // Common vendor items
  [-63]: "drop", // Zone drops
  [-46]: "drop", // Rares
  [-56]: "drop", // Treasures
  [-61]: "drop", // World bosses
  [-27]: "drop", // Drops
  [-19]: "drop", // Common boss drops
};
const CATEGORY_KINDS: Record<string, LearnKind> = {
  Professions: "trainer",
  Instances: "drop",
  WorldDrops: "drop",
  Craftables: "crafted",
  Holidays: "event",
  WorldEvents: "event",
};
const HEADER_PROFESSIONS = -44;
const CURRENCY_MERCHANTS_FAVOR = 3402;

export interface Origin {
  learned: Set<LearnKind>;
  /** The specialization's spell id. */
  spec: number | null;
  /** The recipe items it names. */
  items: Set<number>;
}

interface Place {
  call: string | null;
  id: number | null;
}

const isTable = (v: LuaValue): v is LuaTable => typeof v === "object" && v.type === "table";

function costsFavor(props: LuaTable | undefined): boolean {
  const cost = props?.keys.get("cost");
  if (!cost || !isTable(cost)) return false;
  return cost.list.some((c) => isTable(c) && c.list[0] === "c" && c.list[1] === CURRENCY_MERCHANTS_FAVOR);
}

function kindOf(category: string, path: Place[], props: LuaTable | undefined): LearnKind | null {
  if (costsFavor(props)) return "favor";
  for (const { call, id } of [...path].reverse()) {
    if (call === "q") return "quest";
    if (call === "h" && id !== null && HEADERS[id]) return HEADERS[id];
    // A profession heading inside a zone: a trainer, unless the recipe is an item someone sells.
    if (call === "h" && id === HEADER_PROFESSIONS && category !== "Professions") return props?.keys.has("itemID") ? "vendor" : "trainer";
  }
  return CATEGORY_KINDS[category] ?? null;
}

/**
 * How each recipe is learned. `byItem` maps recipe items to the recipe they
 * teach, because some entries only name the item.
 */
export function readOrigins(files: Iterable<string>, recipes: ReadonlySet<number>, byItem: ReadonlyMap<number, number[]>): Map<number, Origin> {
  const out = new Map<number, Origin>();
  const visit = (category: string, value: LuaValue, path: Place[]): void => {
    if (typeof value !== "object") return;
    if (value.type === "table") {
      for (const v of value.list) visit(category, v, path);
      for (const v of value.keys.values()) visit(category, v, path);
      return;
    }
    if (value.type !== "call") return;
    const id = typeof value.args[0] === "number" ? value.args[0] : null;
    const props = value.args.find(isTable);
    if (id !== null && (value.name === "r" || value.name === "i")) {
      const spells = value.name === "r" ? (recipes.has(id) ? [id] : []) : (byItem.get(id) ?? []);
      const kind = spells.length > 0 ? kindOf(category, path, props) : null;
      for (const spell of kind ? spells : []) {
        const origin = out.get(spell) ?? { learned: new Set<LearnKind>(), spec: null, items: new Set<number>() };
        origin.learned.add(kind!);
        const item = value.name === "i" ? id : props?.keys.get("itemID");
        if (typeof item === "number") origin.items.add(item);
        const needs = props?.keys.get("requireSkill");
        // Profession ids are small; a specialization is a spell.
        if (typeof needs === "number" && needs > 5000) origin.spec = needs;
        out.set(spell, origin);
      }
    }
    const here = [...path, { call: value.name, id }];
    if (value.callee) visit(category, value.callee, here);
    for (const arg of value.args) visit(category, arg, here);
  };
  for (const file of files) for (const [category, value] of parseCategories(file)) visit(category, value, []);
  return out;
}

/** The skill each recipe is learned at: lines such as `[2329] = 15,`. */
export function readSkills(file: string): Map<number, number> {
  return new Map([...file.matchAll(/^\s*\[(\d+)\] = (\d+),/gm)].map((m) => [Number(m[1]), Number(m[2])]));
}
