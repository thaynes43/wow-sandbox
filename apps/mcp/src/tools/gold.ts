import * as z from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Database } from "@wow/db";
import { DEFAULT_MARKET_SLUG, findMarket } from "@wow/auctions";
import {
  BATCH_MAX,
  findRecipe,
  GATHER_KINDS,
  gatherKindsOf,
  getOwnCrafts,
  MODES,
  nameUnrecorded,
  paysBackAfter,
  professionsProblem,
  ProfessionsRefused,
  RANKING_RULE,
  RAW_QUANTITY,
  recommendNow,
  SECONDARY_PROFESSIONS,
  setKnownRecipes,
  setOwnProfessions,
  waysToGather,
  type Batch,
  type Crafter,
  type RawSale,
  type Recommendation,
} from "@wow/crafting";
import { siteUrl } from "@wow/site";
import { mcpLog } from "../log.js";
import { UNKNOWN_MARKET } from "./auctions.js";
import { aboutPrices, itemView, market, materialView, profession, skill } from "./crafting.js";
import { fail, money, noPersonalScope, NOT_SIGNED_IN, ok, READ_ONLY } from "./shared.js";
import { caller } from "./uploads.js";

// Ways to make gold with someone's trade skills (ADR-009): the same ranking as
// the page, and the caller's own saved professions. Whose they are comes from
// the token. Saving them needs the `personal` scope.

export const GOLD_TOOL_LIMITS = { picksMax: 10, picksDefault: 5, professionsMax: 5, recipesMax: 200 } as const;

const professionList = z
  .array(z.object({ profession, skill }))
  .max(GOLD_TOOL_LIMITS.professionsMax)
  .describe(`At most two primary professions plus ${SECONDARY_PROFESSIONS.join(", ")}, each with its skill.`);
const recipeIds = z.array(z.number().int().positive().max(2_147_483_647)).max(GOLD_TOOL_LIMITS.recipesMax);

const crafterView = (c: Crafter) => ({
  professions: c.professions,
  recipesBeyondTrainers: c.recipes.map((id) => ({ recipeId: id, name: findRecipe(id)?.name ?? null })),
});

function batchView({ craft, deepEnough }: Batch) {
  return { crafts: craft.crafts, youPay: money(craft.cost), craftingAdds: craft.adds === null ? null : signed(craft.adds), enoughListedToSellThem: deepEnough };
}

const signed = (copper: number) => ({ copper, text: `${copper < 0 ? "-" : ""}${money(Math.abs(copper))!.text}` });

function pickView(r: Recommendation, batches: Batch[], names: ReadonlyMap<number, { name: string }>) {
  const sale = r.sale!;
  const learn = r.learn;
  const pays = paysBackAfter(r);
  return {
    recipeId: r.recipe.id,
    name: r.recipe.name,
    profession: r.recipe.profession,
    skill: r.recipe.skill,
    ...(r.recipe.cooldown ? { cooldownHours: Math.round((r.recipe.cooldown / 3600) * 100) / 100 } : {}),
    crafts: r.crafts,
    makes: { ...itemView(r.recipe.makes!), ...names.get(r.recipe.makes!), quantity: r.makes },
    youPay: money(r.cost),
    saleAfterCut: money(sale.net),
    gain: signed(r.margin!),
    ownMaterialsWouldSellFor: money(r.worth),
    craftingAdds: signed(r.adds),
    listed: sale.quantity,
    auctions: sale.auctions,
    ...(sale.askingNow ? { note: "Asks more than usual right now, so it counts at the usual price.", askingNow: money(sale.askingNow), usually: money(sale.unitPrice) } : {}),
    materials: r.materials.map(materialView),
    ...(batches.length > 1 ? { otherAmounts: batches.map(batchView) } : {}),
    ...(learn
      ? {
          needsRecipe: {
            from: learn.ways,
            ...(learn.spec ? { onlyForSpecialization: learn.spec } : {}),
            atAuctionHouse: learn.auction ? { itemId: learn.auction.itemId, name: learn.auction.name, price: money(learn.auction.price), listed: learn.auction.listed } : null,
            ...(learn.favor ? { merchantsFavor: learn.favor.favor, standing: learn.favor.standing } : {}),
            ...(pays !== null ? { paysForItselfAfterCrafts: pays } : {}),
          },
        }
      : {}),
  };
}

const rawView = ({ itemId, sale }: RawSale) => ({
  ...itemView(itemId),
  gatheredBy: waysToGather(itemId).filter((w) => !w.rare && !w.where).map(({ by, skill: needs }) => ({ by, skill: needs ?? "not known" })),
  each: money(sale.unitPrice),
  [`${RAW_QUANTITY}AfterCut`]: money(sale.net),
  listed: sale.quantity,
});

export function registerGoldTools(server: McpServer, db: Database): void {
  server.registerTool(
    "crafting_get_my_professions",
    {
      title: "My professions",
      description: "The user's own saved professions with skill, and the recipes they said they have beyond the ones every trainer teaches. crafting_recommend uses them.",
      inputSchema: {},
      annotations: READ_ONLY,
    },
    async (_args, extra) => {
      const who = caller(extra.authInfo);
      if (!who) return fail(NOT_SIGNED_IN);
      const own = await getOwnCrafts(db, who.userId);
      mcpLog("tool", { name: "crafting_get_my_professions", results: own.professions.length });
      return ok({ ...crafterView(own), ...(own.professions.length === 0 ? { hint: "None saved yet. Ask the user for their professions and skill." } : {}) });
    },
  );

  server.registerTool(
    "crafting_set_my_professions",
    {
      title: "Save my professions",
      description:
        "Saves the user's own professions and skill, and which recipes they have. `professions` replaces the whole saved list, so send all of them. Recipes from a trainer are assumed at the right skill and need no mark; add only recipes the user says they have from drops, vendors, quests or Merchant's Favor. Only change what the user asked for.",
      inputSchema: {
        professions: professionList.optional().describe("The whole new list. Omit it to leave the professions as they are."),
        addRecipes: recipeIds.optional().describe("Recipes the user has, by recipeId from crafting_search_recipes or crafting_recommend."),
        removeRecipes: recipeIds.optional().describe("Recipes the user does not have after all."),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ professions, addRecipes = [], removeRecipes = [] }, extra) => {
      const who = caller(extra.authInfo);
      if (!who?.scopes.includes("personal")) {
        mcpLog("tool_refused", { name: "crafting_set_my_professions", reason: "insufficient_scope" });
        const refused = noPersonalScope("/crafting");
        return fail({ ...refused, message: `${refused.message} Or pass professions to crafting_recommend.`, useTool: "crafting_recommend" });
      }
      const problem = professions ? professionsProblem(professions) : null;
      if (problem) return fail({ reason: "invalid_input", message: problem, fields: ["professions"] });
      try {
        await setKnownRecipes(db, who.userId, addRecipes, true);
        await setKnownRecipes(db, who.userId, removeRecipes, false);
        if (professions) await setOwnProfessions(db, who.userId, professions);
      } catch (error) {
        // The professions were checked above, so this is about a recipe.
        if (error instanceof ProfessionsRefused) return fail({ reason: "not_found", message: `${error.message} Nothing was saved.`, fields: ["addRecipes"], useTool: "crafting_search_recipes" });
        throw error;
      }
      const own = await getOwnCrafts(db, who.userId);
      mcpLog("tool", { name: "crafting_set_my_professions", results: own.professions.length });
      return ok({ saved: crafterView(own) });
    },
  );

  server.registerTool(
    "crafting_recommend",
    {
      title: "Ways to make gold with trade skills",
      description: [
        "What is worth crafting now with someone's professions, best first. farm_all: they gather every material and buy only from vendors. farm_some: they gather what their skills allow and buy the rest. buy_all: they buy everything and craft.",
        RANKING_RULE,
        "Gathered materials are not free: each result says what they would sell for as they are, and sellAsIs lists the ones nothing they can make adds to. Tell people when selling the materials is better.",
        "Asking prices, not sales: nothing here says that anyone buys. How long gathering takes is not known.",
        "Uses the user's saved professions unless you pass others.",
      ].join(" "),
      inputSchema: {
        mode: z.enum(MODES).describe("farm_all, farm_some or buy_all. The answer also gives the best of each."),
        crafts: z.number().int().min(1).max(BATCH_MAX).optional().describe("How many times to make each recipe; default 5. Recipes with a cooldown count once."),
        professions: professionList.optional().describe("Instead of the saved ones, for example for another character. Saved recipes then don't count; pass knownRecipes."),
        knownRecipes: recipeIds.optional().describe("Recipes they have beyond the trainers', by recipeId. Added to the saved ones when professions is omitted."),
        gather: z.array(z.enum(GATHER_KINDS)).max(GATHER_KINDS.length).optional().describe("What they go out for; default everything their skills allow. Loot is what creatures drop, Enchanting is disenchanting gear."),
        limit: z.number().int().min(1).max(GOLD_TOOL_LIMITS.picksMax).optional().describe(`Results per list, at most ${GOLD_TOOL_LIMITS.picksMax}; default ${GOLD_TOOL_LIMITS.picksDefault}.`),
        market,
      },
      annotations: READ_ONLY,
    },
    async ({ mode, crafts = 5, professions, knownRecipes = [], gather, limit = GOLD_TOOL_LIMITS.picksDefault, market: slug }, extra) => {
      const problem = professions ? professionsProblem(professions) : null;
      if (problem) return fail({ reason: "invalid_input", message: problem, fields: ["professions"] });
      const found = await findMarket(db, slug ?? DEFAULT_MARKET_SLUG);
      if (!found) return fail(UNKNOWN_MARKET);
      const who = caller(extra.authInfo);
      const saved = professions || !who ? null : await getOwnCrafts(db, who.userId);
      const crafter: Crafter = saved ? { professions: saved.professions, recipes: [...saved.recipes, ...knownRecipes] } : { professions: professions ?? [], recipes: knownRecipes };
      if (crafter.professions.length === 0) {
        return fail({
          reason: "missing_input",
          message: `No professions saved. Ask the user for their professions and skill and pass them as professions, or have them save them at ${siteUrl()}/crafting.`,
          fields: ["professions"],
        });
      }

      const now = await recommendNow(db, found.id, crafter, { crafts, gather });
      const { ready, toLearn, sellAsIs, tooFewListed } = now.modes[mode];
      const [mine, others] = [ready.slice(0, limit), toLearn.slice(0, limit)];
      const names = await nameUnrecorded(db, [...mine, ...others]);
      const view = (r: Recommendation) => pickView(r, now.batches(mode, r.recipe), names);
      mcpLog("tool", { name: "crafting_recommend", results: mine.length + others.length });
      return ok({
        market: found.slug,
        mode,
        crafts,
        for: { ...(saved ? { savedProfessions: true } : {}), professions: crafter.professions, gathers: mode === "buy_all" ? [] : (gather ?? gatherKindsOf(crafter)) },
        rule: RANKING_RULE,
        bestOfEachMode: Object.fromEntries(MODES.map((m) => [m, now.modes[m].ready[0] ? { name: now.modes[m].ready[0]!.recipe.name, craftingAdds: signed(now.modes[m].ready[0]!.adds) } : null])),
        worthMaking: mine.map(view),
        withARecipeTheyLack: others.map(view),
        sellAsIs: sellAsIs.slice(0, limit).map(rawView),
        more: { worthMaking: ready.length - mine.length, withARecipeTheyLack: toLearn.length - others.length, tooFewListedToCount: tooFewListed },
        ...aboutPrices(now),
      });
    },
  );
}
