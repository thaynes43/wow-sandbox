import { REWARDS, type Standing } from "@wow/favor/data";
import { createCalculator, type Calculator, type CraftPrices, type CraftSettings, type Material, type PricedCraft, type Sale } from "./calculate.js";
import { canBeLearned, findItem, findVendorGood, GATHERING, RECIPES, waysToGather, type GatherKind, type LearnKind, type Profession, type RecipeRow } from "./data/index.js";

// Ways to make gold with someone's trade skills, best first (ADR-009). Pure,
// and built on the one calculation of a craft (calculate.ts).

/** Gather every material, gather some and buy the rest, or buy everything. */
export const MODES = ["farm_all", "farm_some", "buy_all"] as const;
export type Mode = (typeof MODES)[number];

/** How many crafts to look at. */
export const BATCHES = [1, 5, 20] as const;
export const BATCH_MAX = 100;

/** Fewer auctions than this is a thin market: one or two sellers set the price, and nothing says anyone buys. */
export const DEEP_MARKET_AUCTIONS = 20;
/** And this many have to be listed for each one the player would add. */
export const LISTED_PER_SOLD = 4;
/** It has to add at least this much, in percent of what goes in: prices move by about that much within a day. */
export const MIN_ADDS_PERCENT = 10;

export const RANKING_RULE = `Ranked by what crafting adds: the sale after the cut, less what you pay and what your own materials would have sold for. Only with ${DEEP_MARKET_AUCTIONS} auctions or more, ${LISTED_PER_SOLD} listed for each one you would sell, and at least ${MIN_ADDS_PERCENT}% added.`;

export interface OwnProfession {
  profession: Profession;
  skill: number;
}

/** Whose trade skills. */
export interface Crafter {
  professions: readonly OwnProfession[];
  /** Recipes they have beyond the ones every trainer teaches. */
  recipes: readonly number[];
}

export interface RecommendRequest {
  mode: Mode;
  /** How many times to make each recipe. */
  crafts: number;
  /** What the player goes out for. Default: everything their skills allow. */
  gather?: readonly GatherKind[];
}

/** Where a recipe can be had. */
export interface HowToLearn {
  ways: LearnKind[];
  /** Only someone with this specialization can learn it. */
  spec?: string;
  /** The cheapest listing of an item that teaches it. */
  auction: { itemId: number; name: string; price: number; listed: number } | null;
  favor: { favor: number; copper: number; standing: Standing | null } | null;
}

export interface Recommendation extends PricedCraft {
  adds: number;
  /** Set when the player does not have the recipe. */
  learn?: HowToLearn;
}

/** A material that sells better than anything the player can make from it. */
export interface RawSale {
  itemId: number;
  sale: Sale;
}

export interface Recommendations {
  /** Recipes the player has. */
  ready: Recommendation[];
  /** Recipes they could learn at their skill. */
  toLearn: Recommendation[];
  /** For a player who gathers: what to sell as it is, the dearest first. */
  sellAsIs: RawSale[];
  /** Crafts that would gain something but have too few listed. */
  tooFewListed: number;
}

/** Everyone at the right skill can learn it from a trainer, or starts with it. */
export const isAssumed = (r: RecipeRow): boolean => !r.spec && (r.learned.includes("trainer") || r.learned.includes("start"));

const skillOf = (crafter: Crafter, profession: string): number => crafter.professions.find((p) => p.profession === profession)?.skill ?? 0;

/** The recipes their skills are high enough for, whether they have them or not. */
export function recipesInReach(crafter: Crafter, recipes: readonly RecipeRow[] = RECIPES): RecipeRow[] {
  return recipes.filter((r) => canBeLearned(r) && r.skill !== null && r.skill <= skillOf(crafter, r.profession));
}

export function hasRecipe(crafter: Crafter, r: RecipeRow): boolean {
  return canBeLearned(r) && r.skill !== null && r.skill <= skillOf(crafter, r.profession) && (isAssumed(r) || crafter.recipes.includes(r.id));
}

/** What someone with these professions can gather: anyone can loot. */
export function gatherKindsOf(crafter: Crafter): GatherKind[] {
  return (["Herbalism", "Mining", "Skinning", "Fishing", "Enchanting", "Loot"] as const).filter((k) => k === "Loot" || skillOf(crafter, k) > 0);
}

/**
 * Whether the player can go out and collect a material. Not when it is a rare
 * find, only drops in dungeons or part of the year, or nobody knows where it
 * comes from.
 */
export function canGather(crafter: Crafter, kinds: readonly GatherKind[] = gatherKindsOf(crafter)): (itemId: number) => boolean {
  return (itemId) =>
    waysToGather(itemId).some((w) => !w.rare && !w.where && kinds.includes(w.by) && (w.by === "Loot" || skillOf(crafter, w.by) >= (w.skill ?? 1)));
}

const favorById = new Map(REWARDS.flatMap((r) => [r.itemId, r.hordeItemId].flatMap((id) => (id ? [[id, r] as const] : []))));

function howToLearn(recipe: RecipeRow, calculator: Calculator): HowToLearn {
  const listed = recipe.taughtBy.flatMap((itemId) => {
    const sale = findItem(itemId)?.binds ? null : calculator.sale(itemId, 1);
    return sale ? [{ itemId, name: findItem(itemId)!.name, price: sale.askingNow ?? sale.unitPrice, listed: sale.quantity }] : [];
  });
  const reward = recipe.taughtBy.map((id) => favorById.get(id)).find((r) => r !== undefined);
  return {
    ways: recipe.learned,
    ...(recipe.spec ? { spec: recipe.spec } : {}),
    auction: listed.sort((a, b) => a.price - b.price)[0] ?? null,
    favor: reward ? { favor: reward.favor, copper: reward.copper ?? 0, standing: reward.standing } : null,
  };
}

/** A recipe with a cooldown can be made once, whatever the batch. */
export const craftsFor = (recipe: RecipeRow, crafts: number): number => (recipe.cooldown ? 1 : crafts);

/** Enough are listed to trust the price, and for the market to take this many more. */
export const isDeepEnough = (sale: Sale | null, quantity: number): boolean => sale !== null && sale.auctions >= DEEP_MARKET_AUCTIONS && sale.quantity >= quantity * LISTED_PER_SOLD;

const addsEnough = (c: PricedCraft): boolean => c.adds !== null && c.adds > 0 && c.adds * 100 >= MIN_ADDS_PERCENT * ((c.cost ?? 0) + (c.worth ?? 0));

function uses(materials: readonly Material[], test: (m: Material) => boolean): boolean {
  return materials.some((m) => test(m) || (m.how === "make" && uses(m.materials, test)));
}
const isGathered = (m: Material) => m.how === "gather";
/** Goods that every trade vendor sells count as the vendor's, also when someone lists them for less. */
const isFromPlayers = (m: Material) => m.how === "buy" && m.fromAuctions > 0 && (findVendorGood(m.itemId)?.where !== undefined || !findVendorGood(m.itemId));

/** What sets the three ways apart, so that no craft shows up under two of them. */
const fits: Record<Mode, (c: PricedCraft) => boolean> = {
  farm_all: (c) => uses(c.materials, isGathered),
  farm_some: (c) => uses(c.materials, isGathered) && uses(c.materials, isFromPlayers),
  buy_all: () => true,
};

export function settingsFor(crafter: Crafter, { mode, gather }: Pick<RecommendRequest, "mode" | "gather">): CraftSettings {
  return {
    canMake: (r) => hasRecipe(crafter, r),
    auctionHouse: mode !== "farm_all",
    ...(mode === "buy_all" ? {} : { gather: canGather(crafter, gather) }),
  };
}

/**
 * The crafts worth making, by what crafting adds. The rest is left out, not
 * ranked low: no price for the result or a material, too few listed, or too
 * small a gain.
 */
export function recommend(prices: CraftPrices, crafter: Crafter, request: RecommendRequest, settings: CraftSettings = {}): Recommendations {
  const calculator = createCalculator(prices, { ...settings, ...settingsFor(crafter, request) });
  const ready: Recommendation[] = [];
  const toLearn: Recommendation[] = [];
  let tooFewListed = 0;
  for (const recipe of recipesInReach(crafter, settings.recipes)) {
    const craft = calculator.price(recipe, craftsFor(recipe, request.crafts));
    if (!addsEnough(craft) || !fits[request.mode](craft)) continue;
    if (!isDeepEnough(craft.sale, craft.makes)) {
      tooFewListed++;
      continue;
    }
    const found = { ...craft, adds: craft.adds! };
    if (hasRecipe(crafter, recipe)) ready.push(found);
    else toLearn.push({ ...found, learn: howToLearn(recipe, calculator) });
  }
  const best = (a: Recommendation, b: Recommendation) => b.adds - a.adds || a.recipe.name.localeCompare(b.recipe.name) || a.recipe.id - b.recipe.id;
  ready.sort(best);
  toLearn.sort(best);

  return { ready, toLearn, sellAsIs: request.mode === "buy_all" ? [] : sellAsIs(ready, crafter, request, calculator), tooFewListed };
}

/** How many of a material the sale of it is worked out for. */
export const RAW_QUANTITY = 20;

function sellAsIs(ready: readonly Recommendation[], crafter: Crafter, request: RecommendRequest, calculator: Calculator): RawSale[] {
  const better = new Set<number>();
  const note = (materials: readonly Material[]): void =>
    materials.forEach((m) => {
      if (m.how === "gather") better.add(m.itemId);
      if (m.how === "make") note(m.materials);
    });
  for (const c of ready) note(c.materials);
  const mine = canGather(crafter, request.gather);
  return [...new Set(GATHERING.map((g) => g.id))]
    .filter((id) => mine(id) && !better.has(id))
    .flatMap((itemId) => {
      const sale = calculator.sale(itemId, RAW_QUANTITY);
      return isDeepEnough(sale, RAW_QUANTITY) ? [{ itemId, sale: sale! }] : [];
    })
    .sort((a, b) => b.sale.unitPrice - a.sale.unitPrice || a.itemId - b.itemId);
}

/** How many crafts it takes to earn back a recipe's price at the auction house. */
export function paysBackAfter(r: Recommendation): number | null {
  return r.learn?.auction ? Math.ceil(r.learn.auction.price / (r.adds / r.crafts)) : null;
}
