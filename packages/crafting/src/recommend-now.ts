import { getItemNames } from "@wow/auctions";
import type { Database } from "@wow/db";
import { createCalculator, pricedItems, type Calculator, type PricedCraft } from "./calculate.js";
import { findItem, GATHERING, type GatherKind, type RecipeRow } from "./data/index.js";
import { originOf, readPrices, type PricedCrafts } from "./prices.js";
import {
  BATCHES,
  craftsFor,
  hasRecipe,
  isDeepEnough,
  MODES,
  recipesInReach,
  recommend,
  settingsFor,
  type Crafter,
  type Mode,
  type Recommendation,
  type Recommendations,
} from "./recommend.js";

// Recommendations at one market's newest prices. The page and the MCP tools
// both call this.

/** One craft made 1, 5 or 20 times. */
export interface Batch {
  craft: PricedCraft;
  /** Enough are listed for the market to take this many. */
  deepEnough: boolean;
}

export interface RecommendNow extends Pick<PricedCrafts, "asOf" | "sources"> {
  modes: Record<Mode, Recommendations>;
  batches(mode: Mode, recipe: RecipeRow): Batch[];
}

export async function recommendNow(
  db: Database,
  marketId: number,
  crafter: Crafter,
  { crafts, gather }: { crafts: number; gather?: readonly GatherKind[] },
): Promise<RecommendNow> {
  const recipes = recipesInReach(crafter);
  const needed = new Set([
    ...pricedItems(recipes, { canMake: (r) => hasRecipe(crafter, r) }),
    ...recipes.filter((r) => !hasRecipe(crafter, r)).flatMap((r) => r.taughtBy),
    ...GATHERING.map((g) => g.id),
  ]);
  const prices = await readPrices(db, marketId, [...needed], { usual: true });
  const modes = Object.fromEntries(MODES.map((mode) => [mode, recommend(prices, crafter, { mode, crafts, gather })])) as Record<Mode, Recommendations>;
  const calculators = new Map<Mode, Calculator>();
  return {
    modes,
    ...originOf(prices),
    batches(mode, recipe) {
      const calculator = calculators.get(mode) ?? createCalculator(prices, settingsFor(crafter, { mode, gather }));
      calculators.set(mode, calculator);
      return [...new Set(BATCHES.map((n) => craftsFor(recipe, n)))].map((n) => {
        const craft = calculator.price(recipe, n);
        return { craft, deepEnough: isDeepEnough(craft.sale, craft.makes) };
      });
    },
  };
}

/** Names for crafted items the last import could name only after their recipe. None today; a new build can bring some. */
export async function nameUnrecorded(db: Database, shown: readonly Pick<Recommendation, "recipe">[]): Promise<Map<number, { name: string; quality: number | null }>> {
  return getItemNames(
    db,
    shown.flatMap(({ recipe }) => (recipe.makes !== null && (findItem(recipe.makes)?.quality ?? null) === null ? [recipe.makes] : [])),
  );
}
