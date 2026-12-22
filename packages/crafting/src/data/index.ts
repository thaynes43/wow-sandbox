// The recipes and vendor goods, with no database behind them.
import file from "./recipes.json" with { type: "json" };
import type { GatherRow, ItemRow, Profession, RecipeRow, RecipeSource, SourceId } from "./types.js";
import { VENDOR_GOODS, type VendorGood } from "./vendor-goods.js";

export * from "./types.js";
export { VENDOR_GOODS, VENDOR_GOODS_CHECKED, type VendorGood } from "./vendor-goods.js";

export const RECIPES: readonly RecipeRow[] = file.recipes;
/** Every way to gather a material (ADR-009). */
export const GATHERING: readonly GatherRow[] = file.gathering;
export const RECIPE_SOURCES: Readonly<Record<SourceId, RecipeSource>> = file.sources;

const recipesById = new Map(RECIPES.map((r) => [r.id, r]));
const itemsById = new Map(file.items.map((i) => [i.id, i]));
const gatheringById = new Map<number, GatherRow[]>();
for (const g of GATHERING) gatheringById.set(g.id, [...(gatheringById.get(g.id) ?? []), g]);
const vendorById = new Map(VENDOR_GOODS.map((v) => [v.itemId, v]));

export const findRecipe = (id: number): RecipeRow | undefined => recipesById.get(id);
export const findItem = (id: number): ItemRow | undefined => itemsById.get(id);
/** Empty when nobody knows where it comes from. */
export const waysToGather = (itemId: number): readonly GatherRow[] => gatheringById.get(itemId) ?? [];
export const findVendorGood = (itemId: number): VendorGood | undefined => vendorById.get(itemId);

/** Someone knows a way to learn it. The others are in the game's files and maybe not in the game. */
export const canBeLearned = (r: RecipeRow): boolean => r.learned.length > 0;

export function recipesOf(profession: Profession): RecipeRow[] {
  return RECIPES.filter((r) => r.profession === profession);
}

export interface RecipeSearch {
  /** Words in the name of the recipe, the item it makes, or a material. */
  query?: string;
  profession?: Profession;
  /** Leaves out recipes that need more skill than this. */
  skill?: number;
}

/** Recipes by words, profession and skill, lowest skill first. */
export function searchRecipes({ query, profession, skill }: RecipeSearch): RecipeRow[] {
  const words = (query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  return RECIPES.filter((r) => {
    if (profession && r.profession !== profession) return false;
    if (skill !== undefined && (r.skill === null || r.skill > skill)) return false;
    if (words.length === 0) return true;
    const texts = [r.name, r.makes ? (findItem(r.makes)?.name ?? "") : "", ...r.materials.map(([id]) => findItem(id)?.name ?? "")].map((t) => t.toLowerCase());
    return texts.some((t) => words.every((w) => t.includes(w)));
  }).sort((a, b) => (a.skill ?? 999) - (b.skill ?? 999) || a.name.localeCompare(b.name));
}
