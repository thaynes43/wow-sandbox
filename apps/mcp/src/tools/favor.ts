import * as z from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Database } from "@wow/db";
import { DEFAULT_MARKET_SLUG, findMarket, recordStatus, type MaybeDetails } from "@wow/auctions";
import {
  CAMPS,
  CRATES,
  findReward,
  findSupplyItem,
  FIRST_CRATES,
  getRewardDetails,
  LIMITS,
  PLAN_LIMITS,
  planForMarket,
  PROFESSIONS,
  rewardFor,
  rewardLines,
  searchRewards,
  SIMPLE_RULE,
  SOURCES,
  type FavorPlan,
  type PlanView,
  type SourceId,
} from "@wow/favor";
import { mcpLog } from "../log.js";
import { UNKNOWN_MARKET } from "./auctions.js";
import { fail, hoursSince, money, ok, READ_ONLY } from "./shared.js";

// The Merchant's Favor tool family. The facts are the section's checked data
// file and the plan is the one the page shows. All read-only and bounded.

export const FAVOR_TOOL_LIMITS = { rewardsMax: 100, rewardsDefault: 50 } as const;

const PRICE_NOTE =
  "Prices are asking prices in copper (1g = 100s = 10000c). They can be gone when someone gets there. Prices from source blizzard are Blizzard's data.";

const levelArg = z
  .number()
  .int()
  .min(PLAN_LIMITS.levelMin)
  .max(PLAN_LIMITS.levelMax)
  .optional()
  .describe("Character level. Leaves out crates the character cannot open yet: Expert needs 20, Artisan 35.");

/** Sources once, by id, so each record only carries ids. */
function sourcesOf(ids: SourceId[]) {
  return Object.fromEntries([...new Set(ids)].map((id) => [id, SOURCES[id]]));
}

/** What a recipe makes and takes. Its whole card is in auctions_get_item_price; a list of 100 needs less. */
function recipeView(details: MaybeDetails) {
  const recipe = details?.recipe;
  if (!recipe) return null;
  return {
    itemId: recipe.item.id,
    name: recipe.item.name,
    ...(recipe.item.needs ? { needs: recipe.item.needs } : {}),
    materials: recipe.materials.map((m) => ({ itemId: m.id, name: m.name, quantity: m.quantity })),
  };
}

function planView(plan: PlanView) {
  return {
    cost: money(plan.cost),
    oldestPriceAt: plan.oldestPrice?.toISOString() ?? null,
    oldestPriceAgeHours: hoursSince(plan.oldestPrice),
    buy: plan.purchases
      .filter((p) => p.bought > 0)
      .map((p) => ({
        itemId: p.itemId,
        name: p.name,
        role: p.role,
        quantity: p.bought,
        cost: money(p.cost),
        unitFrom: money(p.unitFrom),
        unitTo: money(p.unitTo),
        priceAgeHours: hoursSince(p.asOf),
      })),
    useOwned: plan.purchases.filter((p) => p.owned > 0).map((p) => ({ itemId: p.itemId, name: p.name, quantity: p.owned })),
    fill: plan.crates.map((c) => ({
      itemId: c.itemId,
      name: c.name,
      crates: c.count,
      favorEach: c.favorEach,
      favorConfirmed: c.favorConfirmed,
      with: c.fills.map((f) => ({ itemId: f.itemId, name: f.name, crates: f.crates, perCrate: f.perCrate, quantity: f.quantity })),
    })),
    handIn: plan.handIn.map((h) => ({ itemId: h.itemId, name: h.name, crates: h.count, favor: h.favor })),
    crates: plan.crateCount,
    favorFromCrates: plan.favorFromCrates,
    favorFromFirstCrateQuests: plan.favorFromFirstCrates,
    favorLeftAfterwards: plan.favorLeft,
    days: plan.days,
  };
}

const MORE_MAY_BE_LISTED =
  "The price levels read do not cover the whole amount. Only the cheapest levels of each item are read, so more may be listed at higher prices. The plan covers favorReachable.";

const STATUS_TEXT: Record<FavorPlan["status"], string> = {
  nothing_chosen: "Choose rewards or a favor amount.",
  too_much: `More than ${PLAN_LIMITS.favor} favor left to earn in one plan. Choose less.`,
  covered: "The favor already held is enough.",
  no_prices: "No crate has an auction price in this market yet, so nothing can be planned.",
  short: "The auction house does not have enough crates or materials for the whole amount. The plan covers favorReachable.",
  ready: "The plan covers everything asked for.",
};

export function registerFavorTools(server: McpServer, db: Database): void {
  server.registerTool(
    "favor_list_rewards",
    {
      title: "List Merchant's Favor rewards",
      description:
        "What Merchant's Favor buys: recipes per profession, titles, a tabard, a toy, a pet and a mount, with favor cost, skill, standing and vendor. `does` says in one line what a reward does, for a recipe what the item it makes does; `makes` names that item and its materials. Those two are Blizzard's data; auctions_get_item_price has an item's whole tooltip. The rest are facts from a checked file with sources; status says whether two independent sources agree.",
      inputSchema: {
        profession: z.enum([...PROFESSIONS, "none"]).optional().describe('A profession, or "none" for rewards that need no profession.'),
        query: z.string().max(64).optional().describe('Words in the reward\'s name or in what it does, e.g. "agility".'),
        faction: z.enum(["alliance", "horde"]).optional().describe("Whose vendors to name; default alliance."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(FAVOR_TOOL_LIMITS.rewardsMax)
          .optional()
          .describe(`At most ${FAVOR_TOOL_LIMITS.rewardsMax}; default ${FAVOR_TOOL_LIMITS.rewardsDefault}.`),
      },
      annotations: READ_ONLY,
    },
    async ({ profession, query, faction = "alliance", limit = FAVOR_TOOL_LIMITS.rewardsDefault }) => {
      const details = await getRewardDetails(db);
      const lines = rewardLines(details);
      const found = searchRewards({ profession, query, lines });
      const shown = found.slice(0, Math.min(limit, FAVOR_TOOL_LIMITS.rewardsMax));
      mcpLog("tool", { name: "favor_list_rewards", results: shown.length });
      return ok({
        company: CAMPS[faction].company,
        zone: CAMPS[faction].zone,
        matches: found.length,
        truncated: found.length > shown.length,
        rewards: shown.map((r) => {
          const { itemId, name, vendor } = rewardFor(r, faction);
          return {
            itemId,
            name,
            kind: r.kind,
            does: lines[itemId] ?? null,
            makes: recipeView(details.get(itemId)),
            blizzardRecord: recordStatus(details.get(itemId)),
            favor: r.favor,
            alsoCosts: r.copper ? money(r.copper) : null,
            profession: r.profession,
            skill: r.skill,
            standing: r.standing,
            vendor: vendor.name,
            alsoOnAuctionHouse: r.sellable === true,
            status: r.status,
            checked: r.checked,
            sources: r.sources,
            ...(r.note ? { note: r.note } : {}),
          };
        }),
        sources: sourcesOf(shown.flatMap((r) => r.sources)),
      });
    },
  );

  server.registerTool(
    "favor_list_crates",
    {
      title: "List Waylaid Crates",
      description:
        "Every Waylaid Crate, the favor it gives and the bundles that fill it (exactly one of them, never a mix), and where to hand it in. A filled crate binds, so only empty ones can be bought. Facts with sources and status.",
      inputSchema: { level: levelArg },
      annotations: READ_ONLY,
    },
    async ({ level = PLAN_LIMITS.levelMax }) => {
      const crates = CRATES.filter((c) => c.minLevel <= level);
      mcpLog("tool", { name: "favor_list_crates", results: crates.length });
      return ok({
        crates: crates.map((c) => ({
          itemId: c.itemId,
          name: c.name,
          favor: c.favor,
          favorStatus: c.favorStatus,
          minLevel: c.minLevel,
          fillWithOneOf: c.fills.map((f) => ({ itemId: f.itemId, name: findSupplyItem(f.itemId)!.name, quantity: f.quantity })),
          contentsStatus: c.contentsStatus,
          checked: c.checked,
          sources: [...new Set([...c.favorSources, ...c.contentsSources])],
          ...(c.note ? { note: c.note } : {}),
        })),
        handIn: Object.fromEntries(
          Object.entries(CAMPS).map(([faction, camp]) => [
            faction,
            { npc: camp.handIn.name, at: camp.handIn.at, place: camp.place, zone: camp.zone },
          ]),
        ),
        firstCratesOnACharacter: FIRST_CRATES,
        cratesPerDayLimit: LIMITS.cratesPerDay ?? "none known; no source names one",
        sources: sourcesOf(crates.flatMap((c) => [...c.favorSources, ...c.contentsSources])),
      });
    },
  );

  server.registerTool(
    "favor_plan",
    {
      title: "Plan crates for Merchant's Favor",
      description: `Works out which empty crates and materials to buy at the auction house to earn favor for the chosen rewards, or a favor amount. ${SIMPLE_RULE} The cheapest plan comes along when it saves at least a gold. ${PRICE_NOTE}`,
      inputSchema: {
        rewards: z
          .array(
            z.object({
              itemId: z.number().int().positive().max(2_147_483_647),
              quantity: z.number().int().min(1).max(PLAN_LIMITS.rewardQuantity).optional(),
            }),
          )
          .max(PLAN_LIMITS.rewards)
          .optional()
          .describe("Rewards to get, by item id from favor_list_rewards."),
        favor: z
          .number()
          .int()
          .min(1)
          .max(PLAN_LIMITS.amount)
          .optional()
          .describe(`A favor amount to reach instead; ignored when rewards are given. At most ${PLAN_LIMITS.favor} may be left to earn after what is held.`),
        held: z.number().int().min(0).max(PLAN_LIMITS.amount).optional().describe("Favor the character has already."),
        firstCrates: z
          .boolean()
          .optional()
          .describe("True when the character never handed in a crate: two one-time quests then add 50 and 25 favor."),
        level: levelArg,
        owned: z
          .array(
            z.object({
              itemId: z.number().int().positive().max(2_147_483_647),
              quantity: z.number().int().min(1).max(PLAN_LIMITS.ownedQuantity),
            }),
          )
          .max(PLAN_LIMITS.owned)
          .optional()
          .describe("Empty crates and crate materials the player has, by item id from favor_list_crates."),
        market: z
          .string()
          .regex(/^[a-z0-9-]{1,64}$/)
          .optional()
          .describe(`Market slug from auctions_list_markets. Defaults to ${DEFAULT_MARKET_SLUG}; its faction picks the vendors.`),
      },
      annotations: READ_ONLY,
    },
    async ({ rewards = [], favor, held, firstCrates, level, owned = [], market }) => {
      const found = await findMarket(db, market ?? DEFAULT_MARKET_SLUG);
      if (!found) return fail(UNKNOWN_MARKET);
      const unknown = rewards.filter((r) => !findReward(r.itemId)).map((r) => r.itemId);
      if (unknown.length > 0) {
        return fail({ reason: "not_found", message: `Not a Merchant's Favor reward: ${unknown.slice(0, 10).join(", ")}. Use favor_list_rewards.`, fields: ["rewards"], useTool: "favor_list_rewards" });
      }
      const notUsed = owned.filter((o) => !findSupplyItem(o.itemId)).map((o) => o.itemId);
      if (notUsed.length > 0) {
        return fail({ reason: "not_found", message: `Not a crate or a crate material: ${notUsed.slice(0, 10).join(", ")}. Use favor_list_crates.`, fields: ["owned"], useTool: "favor_list_crates" });
      }

      const result = await planForMarket(db, found.id, {
        faction: found.faction,
        rewards: rewards.map((r) => ({ itemId: r.itemId, quantity: r.quantity ?? 1 })),
        favor,
        held,
        firstCrates,
        level,
        owned,
      });
      mcpLog("tool", { name: "favor_plan", results: result.plan?.crates.length ?? 0 });
      const camp = CAMPS[found.faction];
      return ok({
        market: found.slug,
        status: result.status,
        statusText: result.moreMayBeListed ? MORE_MAY_BE_LISTED : STATUS_TEXT[result.status],
        note: PRICE_NOTE,
        priceSources: result.priceSources,
        sampleData: result.priceSources.includes("seed"),
        favorNeeded: result.favorNeeded,
        favorHeld: result.favorHeld,
        favorToEarn: result.favorToEarn,
        favorReachable: result.favorReachable,
        plan: result.plan ? planView(result.plan) : null,
        rule: SIMPLE_RULE,
        extraCostOverCheapest: money(result.extraCost),
        cheapestPlan: result.cheapest ? planView(result.cheapest) : null,
        handInTo: { npc: camp.handIn.name, at: camp.handIn.at, place: camp.place, zone: camp.zone },
        rewards: result.rewards.map((r) => ({
          itemId: r.itemId,
          name: r.name,
          quantity: r.quantity,
          favor: r.favor,
          alsoCosts: r.reward.copper ? money(r.reward.copper * r.quantity) : null,
          vendor: r.vendor.name,
          profession: r.reward.profession,
          skill: r.reward.skill,
          standing: r.reward.standing,
          ...(r.onAuctionHouse !== undefined
            ? { buyOutright: r.onAuctionHouse ? { cost: money(r.onAuctionHouse.cost), priceAgeHours: hoursSince(r.onAuctionHouse.asOf) } : null }
            : {}),
        })),
        cratesNotListedNow: result.notListed.map((c) => c.name),
      });
    },
  );
}
