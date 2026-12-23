import * as z from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Database } from "@wow/db";
import { AUCTION_CUT_PERCENT, DEFAULT_MARKET_SLUG, findMarket } from "@wow/auctions";
import {
  canBeLearned,
  findItem,
  findRecipe,
  findVendorGood,
  MIN_AUCTIONS,
  priceProfession,
  priceRecipes,
  PROFESSIONS,
  RECIPE_SOURCES,
  recipesOf,
  searchRecipes,
  SKILL_MAX,
  VENDOR_GOODS_CHECKED,
  waysToGather,
  type Material,
  type PricedCraft,
  type RecipeRow,
} from "@wow/crafting";
import { mcpLog } from "../log.js";
import { UNKNOWN_MARKET } from "./auctions.js";
import { fail, hoursSince, money, ok, READ_ONLY } from "./shared.js";

// The crafting tool family: recipes from the section's data file, priced with
// the same calculation as the page. All read-only and bounded.

export const CRAFTING_TOOL_LIMITS = { recipesMax: 50, recipesDefault: 25, marginsMax: 50, marginsDefault: 20, offsetMax: 1000, craftsMax: 1000 } as const;

const PRICE_NOTE = `Asking prices in copper (1g = 100s = 10000c), not sales. Materials are priced for the whole amount, up the listings; the sale is the lowest asking price less the ${AUCTION_CUT_PERCENT}% auction house cut. The deposit is not included: it comes back when the item sells. Prices from source blizzard are Blizzard's data.`;

export const profession = z.enum(PROFESSIONS);
export const skill = z.number().int().min(1).max(SKILL_MAX);
export const market = z
  .string()
  .regex(/^[a-z0-9-]{1,64}$/)
  .optional()
  .describe(`Market slug from auctions_list_markets. Defaults to ${DEFAULT_MARKET_SLUG}.`);

const REASONS: Record<NonNullable<PricedCraft["noMargin"]>, string> = {
  enchant: "It makes no item that can be sold.",
  binds: "The item binds when picked up, so it cannot be sold.",
  not_listed: "Nobody lists the item now.",
  few_listed: `Fewer than ${MIN_AUCTIONS} auctions: too few to go by, one odd price could be the whole market.`,
  missing_material: "A material has no price.",
};

export const itemView = (id: number) => ({ itemId: id, name: findItem(id)?.name ?? `Item ${id}` });

function recipeView(r: RecipeRow) {
  return {
    recipeId: r.id,
    name: r.name,
    profession: r.profession,
    skill: r.skill,
    ...(r.skillUnsure ? { skillUnconfirmed: "may be lower" } : {}),
    ...(r.spec ? { specialization: r.spec } : {}),
    makes: r.makes === null ? null : { ...itemView(r.makes), quantity: r.count, ...(r.range ? { quantityRange: r.range } : {}), ...(findItem(r.makes)?.binds ? { bindsOnPickup: true } : {}) },
    materials: r.materials.map(([id, quantity]) => {
      const vendor = findVendorGood(id);
      return { ...itemView(id), quantity, ...(vendor ? { vendorPrice: money(vendor.copper), ...(vendor.where ? { vendor: vendor.where } : {}) } : {}) };
    }),
    learnedFrom: canBeLearned(r) ? r.learned : "nobody has found out yet",
    ...(r.taughtBy.length > 0 ? { taughtBy: r.taughtBy.map(itemView) } : {}),
    ...(r.place ? { place: r.place } : {}),
    ...(r.tools ? { tools: r.tools } : {}),
    ...(r.cooldown ? { cooldownHours: Math.round((r.cooldown / 3600) * 100) / 100 } : {}),
    sources: r.sources,
  };
}

export function materialView(m: Material): Record<string, unknown> {
  const base = { itemId: m.itemId, name: m.name, quantity: m.quantity, how: m.how, cost: money(m.cost) };
  if (m.how === "missing") return { ...base, listed: m.listed, ...(m.binds ? { cannotBeTraded: true } : {}) };
  if (m.how === "gather") return { ...base, by: waysToGather(m.itemId).filter((w) => !w.rare && !w.where).map(({ by, skill: needs }) => ({ by, skill: needs ?? "not known" })), wouldSellFor: money(m.worth) };
  if (m.how === "make") {
    return { ...base, recipeId: m.recipe.id, profession: m.recipe.profession, skill: m.recipe.skill, crafts: m.crafts, ...(m.leftOver > 0 ? { leftOver: m.leftOver } : {}), materials: m.materials.map(materialView) };
  }
  return { ...base, fromAuctionHouse: m.fromAuctions, fromVendor: m.fromVendor, ...(m.vendorWhere ? { vendor: m.vendorWhere } : {}) };
}

function craftView(c: PricedCraft) {
  return {
    recipeId: c.recipe.id,
    name: c.recipe.name,
    skill: c.recipe.skill,
    learnedFrom: c.recipe.learned,
    ...(c.recipe.cooldown ? { cooldownHours: Math.round((c.recipe.cooldown / 3600) * 100) / 100 } : {}),
    makes: c.recipe.makes === null ? null : { ...itemView(c.recipe.makes), quantity: c.makes },
    materialCost: money(c.cost),
    sellsFor: c.sale ? { each: money(c.sale.unitPrice), total: money(c.sale.gross), afterCut: money(c.sale.net), listed: c.sale.quantity, auctions: c.sale.auctions } : null,
    margin: c.margin === null ? null : { copper: c.margin, text: `${c.margin < 0 ? "-" : ""}${money(Math.abs(c.margin))!.text}`, percentOfCost: Math.round(c.marginPercent! * 10) / 10 },
    ...(c.noMargin ? { noMargin: c.noMargin, why: REASONS[c.noMargin] } : {}),
  };
}

export const aboutPrices = (priced: { asOf: Date | null; sources: string[] }) => ({
  note: PRICE_NOTE,
  cutPercent: AUCTION_CUT_PERCENT,
  priceSources: priced.sources,
  sampleData: priced.sources.includes("seed"),
  pricesAt: priced.asOf?.toISOString() ?? null,
  priceAgeHours: hoursSince(priced.asOf),
});

export function registerCraftingTools(server: McpServer, db: Database): void {
  server.registerTool(
    "crafting_list_professions",
    {
      title: "List professions",
      description: "The professions, how many of their recipes are known here, and where the recipe data comes from: source, game build and date.",
      inputSchema: {},
      annotations: READ_ONLY,
    },
    async () => {
      mcpLog("tool", { name: "crafting_list_professions", results: PROFESSIONS.length });
      return ok({
        professions: PROFESSIONS.map((name) => {
          const recipes = recipesOf(name);
          return { name, recipes: recipes.filter(canBeLearned).length, inTheGameFilesOnly: recipes.filter((r) => !canBeLearned(r)).length };
        }),
        skillMax: SKILL_MAX,
        sources: RECIPE_SOURCES,
        vendorPricesChecked: VENDOR_GOODS_CHECKED,
      });
    },
  );

  server.registerTool(
    "crafting_search_recipes",
    {
      title: "Search recipes",
      description:
        "Recipes by words in the name, the item made or a material, by profession and by skill. Gives what each makes and how many, materials with vendor prices, skill, where it is learned, tools and cooldown. No auction prices: use crafting_price_recipe or crafting_margins for those.",
      inputSchema: {
        query: z.string().max(64).optional().describe("Words in the recipe, the item it makes, or a material."),
        profession: profession.optional(),
        skill: skill.optional().describe("Leaves out recipes that need more skill."),
        limit: z.number().int().min(1).max(CRAFTING_TOOL_LIMITS.recipesMax).optional().describe(`At most ${CRAFTING_TOOL_LIMITS.recipesMax}; default ${CRAFTING_TOOL_LIMITS.recipesDefault}.`),
      },
      annotations: READ_ONLY,
    },
    async ({ limit = CRAFTING_TOOL_LIMITS.recipesDefault, ...search }) => {
      const found = searchRecipes(search);
      const shown = found.slice(0, limit);
      mcpLog("tool", { name: "crafting_search_recipes", results: shown.length });
      return ok({ matches: found.length, truncated: found.length > shown.length, recipes: shown.map(recipeView), sources: RECIPE_SOURCES });
    },
  );

  server.registerTool(
    "crafting_margins",
    {
      title: "Margins of a profession's recipes",
      description: `What each recipe of a profession costs to make now, what it sells for and the margin, for a character's skill. Materials are bought or made, whichever is cheaper. ${PRICE_NOTE} Always tell people how many are listed: a thin market may not buy.`,
      inputSchema: {
        profession,
        skill: skill.optional().describe(`The character's skill; default ${SKILL_MAX}. Only recipes that can be learned at it.`),
        sort: z.enum(["margin", "percent", "name"]).optional().describe("margin (default), percent (margin per cost) or name."),
        onlyThisProfession: z.boolean().optional().describe("True: materials are not made with other professions, such as smelting for a blacksmith."),
        limit: z.number().int().min(1).max(CRAFTING_TOOL_LIMITS.marginsMax).optional().describe(`At most ${CRAFTING_TOOL_LIMITS.marginsMax}; default ${CRAFTING_TOOL_LIMITS.marginsDefault}.`),
        offset: z.number().int().min(0).max(CRAFTING_TOOL_LIMITS.offsetMax).optional().describe("Skip this many, to read on."),
        market,
      },
      annotations: READ_ONLY,
    },
    async ({ profession: name, skill: at = SKILL_MAX, sort = "margin", onlyThisProfession, limit = CRAFTING_TOOL_LIMITS.marginsDefault, offset = 0, market: slug }) => {
      const found = await findMarket(db, slug ?? DEFAULT_MARKET_SLUG);
      if (!found) return fail(UNKNOWN_MARKET);
      const priced = await priceProfession(db, found.id, { profession: name, skill: at, sort, ownOnly: onlyThisProfession });
      const shown = priced.crafts.slice(offset, offset + limit);
      mcpLog("tool", { name: "crafting_margins", results: shown.length });
      return ok({
        market: found.slug,
        profession: name,
        skill: at,
        recipes: priced.crafts.length,
        truncated: priced.crafts.length > offset + shown.length,
        crafts: shown.map(craftView),
        ...aboutPrices(priced),
      });
    },
  );

  server.registerTool(
    "crafting_price_recipe",
    {
      title: "Price one recipe",
      description: `One recipe with every material: how many, whether to buy or make it, from where and what it costs, for one or more crafts. ${PRICE_NOTE}`,
      inputSchema: {
        recipeId: z.number().int().positive().max(2_147_483_647).describe("From crafting_search_recipes or crafting_margins."),
        crafts: z.number().int().min(1).max(CRAFTING_TOOL_LIMITS.craftsMax).optional().describe("How many times to make it; default 1. The sale still counts every item at the lowest asking price."),
        market,
      },
      annotations: READ_ONLY,
    },
    async ({ recipeId, crafts = 1, market: slug }) => {
      const recipe = findRecipe(recipeId);
      if (!recipe) return fail({ reason: "not_found", message: "Unknown recipe. Use crafting_search_recipes.", fields: ["recipeId"], useTool: "crafting_search_recipes" });
      const found = await findMarket(db, slug ?? DEFAULT_MARKET_SLUG);
      if (!found) return fail(UNKNOWN_MARKET);
      const priced = await priceRecipes(db, found.id, [recipe], { crafts });
      mcpLog("tool", { name: "crafting_price_recipe", results: 1 });
      const [craft] = priced.crafts;
      return ok({ market: found.slug, crafts, recipe: recipeView(recipe), ...craftView(craft!), materials: craft!.materials.map(materialView), ...aboutPrices(priced), recipeSources: RECIPE_SOURCES });
    },
  );
}
