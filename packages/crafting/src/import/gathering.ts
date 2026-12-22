import type { GatherKind, GatherRow } from "../data/types.js";
import { parseCategories, type LuaTable, type LuaValue } from "./lua.js";

// Where materials come from when nobody sells them, from the same AllTheThings
// files as the recipes (ADR-009). It lists what each gathering profession
// yields, what every node holds and from which skill, and what drops where.

/** Its own numbers: skill lines, and the headers materials stand under. */
const SKILL_LINES: Record<number, GatherKind> = { 182: "Herbalism", 186: "Mining", 333: "Enchanting", 356: "Fishing", 393: "Skinning" };
/** Under a profession, the ability whose list is what it gathers. Smelting and crafted goods stand under others. */
const GATHER_LISTS: Partial<Record<GatherKind, string>> = { Herbalism: "ah2366", Mining: "sp2575", Skinning: "sp8613", Enchanting: "ah13262" };
const LOOT_HEADERS = new Set(["h-63", "h-56"]); // Zone drops, treasures and other things to pick up.
const DROPPED_MATERIALS = "flt56";
const SEASONAL_FISH = new Set(["h-586", "h-587"]);

interface Found {
  id: number;
  by: GatherKind;
  skill?: number | null;
  /** AllTheThings' own words. */
  note?: string;
  where?: GatherRow["where"];
}

const isTable = (v: LuaValue | undefined): v is LuaTable => typeof v === "object" && v.type === "table";
const text = (v: LuaValue | undefined): string | undefined => (typeof v === "string" ? v : undefined);

/** What an item standing at this place in a category file says about its origin. */
function kindAt(category: string, path: string[]): { by: GatherKind; where?: GatherRow["where"] } | null {
  const last = path.at(-1);
  const skill = [...path].reverse().find((p) => p.startsWith("prof"));
  const by = skill ? SKILL_LINES[Number(skill.slice(4))] : undefined;
  if (category === "Craftables") {
    if (!by) return null;
    return last === (GATHER_LISTS[by] ?? skill) ? { by } : null;
  }
  if (path.some((p) => SEASONAL_FISH.has(p))) return { by: "Fishing", where: "season" };
  const inDungeon = category === "Instances" ? { where: "dungeon" as const } : {};
  // A profession heading in a zone or a dungeon: what can be skinned or fished there.
  if (by && last === skill && category !== "Professions") return { by, ...inDungeon };
  if (category === "Instances") return { by: "Loot", where: "dungeon" };
  if (category === "WorldDrops" && path.includes(DROPPED_MATERIALS)) return { by: "Loot" };
  if (category === "Zones" && path.some((p) => LOOT_HEADERS.has(p))) return { by: "Loot" };
  return null;
}

function readAll(files: Iterable<string>, wanted: ReadonlySet<number>): Found[] {
  const found: Found[] = [];
  const visit = (category: string, value: LuaValue, path: string[]): void => {
    if (typeof value !== "object") return;
    if (value.type === "table") {
      for (const v of value.list) visit(category, v, path);
      for (const [key, v] of value.keys) if (key !== "cost" && key !== "sym") visit(category, v, path);
      return;
    }
    if (value.type !== "call") return;
    const id = typeof value.args[0] === "number" ? value.args[0] : null;
    const props = value.args.find(isTable);
    const note = text(props?.keys.get("description"));
    if (value.name === "i" && id !== null && wanted.has(id)) {
      const at = kindAt(category, path);
      if (at) found.push({ id, ...at, ...(note ? { note } : {}) });
    }
    // A node: { "gather", "itemID", what it is named for, what else it holds }. A note on the node is about the first.
    const by = SKILL_LINES[Number(path[1]?.slice(4))];
    const holds = props?.keys.get("sym");
    if (value.name === "o" && category === "Professions" && by && isTable(holds)) {
      const learnedAt = props!.keys.get("learnedAt");
      // Nodes new in Forever without a stated skill say nothing about it; for the old ones it means none is needed.
      const skill = typeof learnedAt === "number" ? learnedAt : by === "Fishing" || props!.keys.has("awp") ? null : 1;
      for (const list of holds.list) {
        if (!isTable(list) || list.list[0] !== "gather") continue;
        list.list.slice(2).forEach((item, n) => {
          if (typeof item === "number" && wanted.has(item)) found.push({ id: item, by, skill, ...(n === 0 && note ? { note } : {}) });
        });
      }
    }
    const here = [...path, `${value.name ?? ""}${id ?? ""}`];
    if (value.callee) visit(category, value.callee, path);
    for (const arg of value.args) visit(category, arg, here);
  };
  for (const file of files) for (const [category, value] of parseCategories(file)) visit(category, value, []);
  return found;
}

/** AllTheThings says so, or the item only comes from blue or epic gear. */
const saysRare = (note: string | undefined): boolean => note !== undefined && /\brare\b|\bepic\b|drop ?rate is (low|\d)/i.test(note);

/**
 * How each wanted item is gathered, one row per way. `rare` marks what nobody
 * can go out and collect a stack of: AllTheThings calls it rare, or it is a
 * green or better item that turns up beside the ordinary yield.
 */
export function readGathering(files: Iterable<string>, wanted: ReadonlySet<number>, qualityOf: (itemId: number) => number | null): GatherRow[] {
  const groups = new Map<string, Found[]>();
  for (const f of readAll(files, wanted)) {
    const key = `${f.id}:${f.by}`;
    groups.set(key, [...(groups.get(key) ?? []), f]);
  }
  const rows = [...groups.values()].map((all): GatherRow => {
    const { id, by } = all[0]!;
    const skills = all.flatMap((f) => (typeof f.skill === "number" ? [f.skill] : []));
    const rare = all.some((f) => saysRare(f.note)) || (by !== "Enchanting" && (qualityOf(id) ?? 0) >= 2);
    const where = all.every((f) => f.where) ? all[0]!.where : undefined;
    return { id, by, ...(skills.length > 0 ? { skill: Math.min(...skills) } : {}), ...(rare ? { rare: true as const } : {}), ...(where ? { where } : {}) };
  });
  return rows.sort((a, b) => a.id - b.id || a.by.localeCompare(b.by));
}
