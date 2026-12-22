import { getLatestListingCounts, getLatestPriceLevels, getUsualPrices, PRICE_LEVEL_LIMITS, type ItemPriceLevels } from "@wow/auctions";
import type { Database } from "@wow/db";
import { createCalculator, pricedItems, sortCrafts, type CraftPrices, type PricedCraft, type SortKey } from "./calculate.js";
import { canBeLearned, recipesOf, SKILL_MAX, type Profession, type RecipeRow } from "./data/index.js";

// Recipes with one market's newest prices. The page and the MCP tools both call this.

export interface PricedCrafts {
  crafts: PricedCraft[];
  /** The age of the oldest price used, null when the market has none of them. */
  asOf: Date | null;
  sources: ItemPriceLevels["source"][];
}

export interface ProfessionRequest {
  profession: Profession;
  skill: number;
  sort: SortKey;
  /** Make materials with this profession only, not with others. */
  ownOnly?: boolean;
}

/**
 * Price levels and auction counts of any number of items, and on request what
 * each usually asks. All of it is read as of one moment, so a feed run in
 * between cannot mix two snapshots.
 */
export async function readPrices(db: Pick<Database, "transaction">, marketId: number, itemIds: number[], { usual: withUsual = false } = {}): Promise<CraftPrices> {
  return db.transaction(
    async (tx) => {
      const levels: ItemPriceLevels[] = [];
      const auctions = new Map<number, number>();
      const usual = new Map<number, number>();
      for (let i = 0; i < itemIds.length; i += PRICE_LEVEL_LIMITS.itemIds) {
        const batch = { marketId, itemIds: itemIds.slice(i, i + PRICE_LEVEL_LIMITS.itemIds) };
        const found = await getLatestPriceLevels(tx, batch);
        levels.push(...found);
        for (const c of await getLatestListingCounts(tx, batch)) if (c.suffixId === 0) auctions.set(c.itemId, c.auctions);
        if (withUsual && found[0]) for (const [id, price] of await getUsualPrices(tx, { ...batch, source: found[0].source })) usual.set(id, price);
      }
      return { levels, auctions, ...(withUsual ? { usual } : {}) };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

/** The recipes of the profession someone with this skill can learn. */
export function recipesAt({ profession, skill }: { profession: Profession; skill: number }): RecipeRow[] {
  return recipesOf(profession).filter((r) => canBeLearned(r) && r.skill !== null && r.skill <= skill);
}

/** Whether a material may be made: in the chosen profession up to the skill, in the others at any skill or not at all. */
export function makerRule({ profession, skill, ownOnly }: Pick<ProfessionRequest, "profession" | "skill" | "ownOnly">): (r: RecipeRow) => boolean {
  return (r) => r.skill !== null && (r.profession === profession ? r.skill <= skill : !ownOnly && r.skill <= SKILL_MAX);
}

export async function priceRecipes(
  db: Database,
  marketId: number,
  recipes: readonly RecipeRow[],
  options: { canMake?: (r: RecipeRow) => boolean; crafts?: number } = {},
): Promise<PricedCrafts> {
  const prices = await readPrices(db, marketId, pricedItems(recipes, options));
  const calculator = createCalculator(prices, options);
  return { crafts: recipes.map((r) => calculator.price(r, options.crafts)), ...originOf(prices) };
}

/** Whose prices these are, and how old the oldest is. */
export function originOf(prices: CraftPrices): Pick<PricedCrafts, "asOf" | "sources"> {
  return {
    asOf: prices.levels.reduce<Date | null>((oldest, l) => (!oldest || l.asOf < oldest ? l.asOf : oldest), null),
    sources: [...new Set(prices.levels.map((l) => l.source))],
  };
}

export async function priceProfession(db: Database, marketId: number, request: ProfessionRequest): Promise<PricedCrafts> {
  const priced = await priceRecipes(db, marketId, recipesAt(request), { canMake: makerRule(request) });
  return { ...priced, crafts: sortCrafts(priced.crafts, request.sort) };
}
