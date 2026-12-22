import { TRAINER_SKILLS, UNSURE_SKILLS } from "../data/checked.js";
import { LEARN_KINDS, SKILL_MAX, type GatherRow, type ItemRow, type LearnKind, type RecipeFile, type RecipeRow, type RecipeSource, type SourceId } from "../data/types.js";
import type { AttItem } from "@wow/game-data";
import type { Origin } from "./att.js";
import type { GameData } from "./game.js";

export interface Built {
  file: RecipeFile;
  /** Recipes left out because they use up what they make (a refill), so they craft nothing. */
  refills: string[];
  /** Recipes left out because an item has no record and nobody knows how to learn them. */
  withoutRecord: string[];
  /** Trainer recipes whose skill is only AllTheThings' fallback and that checked.ts does not cover. */
  toCheck: { id: number; name: string; skill: number }[];
}

/** Puts the two sources and the corrections by hand together. */
export function buildRecipes(
  game: GameData,
  origins: ReadonlyMap<number, Origin>,
  skills: ReadonlyMap<number, number>,
  attItems: ReadonlyMap<number, AttItem>,
  sources: Record<SourceId, RecipeSource>,
  gathering: (materials: ReadonlySet<number>, qualityOf: (itemId: number) => number | null) => GatherRow[] = () => [],
): Built {
  const recipes: RecipeRow[] = [];
  const items = new Map<number, ItemRow>();
  const withoutRecord: string[] = [];
  const refills: string[] = [];
  const toCheck: Built["toCheck"] = [];
  const need = (id: number, fallback: string) => {
    if (items.has(id)) return;
    // The site's order for items neither uploads nor Blizzard name (ADR-011): the game's tables, then AllTheThings.
    const other = attItems.get(id);
    const known = other && { id, name: other.name, quality: other.quality, ...(other.binds ? { binds: true as const } : {}) };
    items.set(id, game.items.get(id) ?? known ?? { id, name: fallback, quality: null });
  };

  for (const r of game.recipes) {
    const origin = origins.get(r.id);
    const kinds = new Set<LearnKind>(origin?.learned);
    if (r.startsWith) {
      kinds.add("start");
      kinds.delete("trainer");
    }
    if (r.materials.some(([id]) => id === r.makes)) {
      refills.push(r.name);
      continue;
    }
    const recorded = [...(r.makes ? [r.makes] : []), ...r.materials.map(([id]) => id)].every((id) => game.items.has(id));
    if (kinds.size === 0 && !recorded) {
      withoutRecord.push(r.name);
      continue;
    }

    const byHand = r.itemSkill === null && !r.startsWith ? TRAINER_SKILLS[r.id] : undefined;
    const fromAtt = r.itemSkill === null && !r.startsWith && byHand === undefined ? skills.get(r.id) : undefined;
    const skill = r.itemSkill ?? (r.startsWith ? 1 : (byHand ?? (fromAtt === undefined ? null : Math.min(SKILL_MAX, fromAtt))));
    // Nobody can have more than the cap, so a higher number is the yellow skill.
    const unsure = fromAtt !== undefined && (fromAtt > SKILL_MAX || UNSURE_SKILLS.has(r.id));
    // An item without a record is an old one, unless AllTheThings names it.
    const taughtBy = r.taughtBy.filter((id) => game.items.has(id) || origin?.items.has(id));
    if (fromAtt !== undefined && fromAtt >= r.yellow && !unsure && kinds.size > 0) toCheck.push({ id: r.id, name: r.name, skill: fromAtt });

    const spec = origin?.spec ? game.spellNames.get(origin.spec) : undefined;
    recipes.push({
      id: r.id,
      name: r.name,
      profession: r.profession,
      ...(spec ? { spec } : {}),
      makes: r.makes,
      count: r.count,
      ...(r.range ? { range: r.range } : {}),
      materials: r.materials,
      skill,
      ...(unsure ? { skillUnsure: true as const } : {}),
      ...(r.tools.length > 0 ? { tools: r.tools } : {}),
      ...(r.place ? { place: r.place } : {}),
      ...(r.cooldown ? { cooldown: r.cooldown } : {}),
      ...(r.cooldownGroup ? { cooldownGroup: r.cooldownGroup } : {}),
      taughtBy,
      learned: LEARN_KINDS.filter((k) => kinds.has(k)),
      sources: ["game", ...(origin || fromAtt !== undefined ? (["att"] as const) : []), ...(byHand !== undefined ? (["checked"] as const) : [])],
    });
    if (r.makes) need(r.makes, r.name);
    for (const [id] of r.materials) need(id, `Item ${id}`);
    for (const id of taughtBy) need(id, `Recipe: ${r.name}`);
  }

  recipes.sort((a, b) => a.profession.localeCompare(b.profession) || a.id - b.id);
  const materials = new Set(recipes.flatMap((r) => r.materials.map(([id]) => id)));
  return {
    file: { sources, items: [...items.values()].sort((a, b) => a.id - b.id), recipes, gathering: gathering(materials, (id) => items.get(id)?.quality ?? null) },
    refills,
    withoutRecord,
    toCheck,
  };
}

/** JSON with one recipe, item or way to gather per line, so a review of the next import shows what changed. */
export function formatRecipeFile(file: RecipeFile): string {
  const lines = (rows: unknown[]) => rows.map((row) => `    ${JSON.stringify(row)}`).join(",\n");
  return `{\n  "sources": ${JSON.stringify(file.sources, null, 2).replaceAll("\n", "\n  ")},\n  "items": [\n${lines(file.items)}\n  ],\n  "recipes": [\n${lines(file.recipes)}\n  ],\n  "gathering": [\n${lines(file.gathering)}\n  ]\n}\n`;
}
