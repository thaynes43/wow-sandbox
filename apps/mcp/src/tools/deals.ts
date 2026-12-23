import * as z from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Database } from "@wow/db";
import {
  AUCTION_CUT_PERCENT,
  countPriceDays,
  DEAL_KINDS,
  DEAL_RULE,
  listAuctionCategories,
  listDeals,
  listWatches,
  markWatchesSeen,
  removeWatch,
  saveWatch,
  USUAL_PRICE,
  variantLabel,
  WATCH_LIMITS,
  type DealSort,
  type StoredDeal,
  type Watch,
} from "@wow/auctions";
import { mcpLog } from "../log.js";
import { QUALITIES } from "./auction-browse.js";
import { findCategory, pageArg, pageView, reversedRange } from "./auction-lists.js";
import { marketArg, resolveMarket, UNKNOWN_MARKET } from "./auctions.js";
import { matchesView, NOT_SEEN, NOTHING_SEEN, readSeenKey, seenKeysArg } from "./seen-key.js";
import { fail, hoursSince, itemRef, money, noPersonalScope, NOT_SIGNED_IN, ok, READ_ONLY } from "./shared.js";
import { caller } from "./uploads.js";

// Deals, and the caller's own watchlist (ADR-010). Whose watchlist it is comes
// from the token, never from an argument. Reading needs `read`; changing the
// watchlist needs the `personal` scope.

export const DEAL_TOOL_LIMITS = { dealsMax: 50, dealsDefault: 20, pageMax: 1000 } as const;

const SORTS = {
  most_gain: { by: "gain", descending: true },
  furthest_below: { by: "off", descending: true },
  cheapest_to_buy: { by: "cost", descending: false },
  dearest_to_buy: { by: "cost", descending: true },
  price_low_first: { by: "price", descending: false },
  price_high_first: { by: "price", descending: true },
  name: { by: "name", descending: false },
} as const satisfies Record<string, DealSort>;
type SortName = keyof typeof SORTS;

const MEASURE = {
  usual: "usual_price",
  rest: "other_listings",
  vendor: "vendor_price",
} as const;

const NOTE = `Asking prices per unit in copper (1g = 100s = 10000c), not sale prices, from Blizzard's auction API (say "Source: Blizzard"). A deal is one item variant's cheapest listings: \`buy\` is how many there are and what all of them cost, \`gain\` is what selling all of them at \`worth\` would leave after the ${AUCTION_CUT_PERCENT}% auction house cut (a vendor takes none). \`unitPrice\` is the cheapest unit's; \`upToUnitPrice\` is the dearest's, given only where they differ. \`measuredAgainst\` says what \`worth\` is. usual_price: the median of each day's lowest price over the last ${USUAL_PRICE.days} days, or less when the item got cheaper; it needs ${DEAL_RULE.minDays} days. other_listings: what the next listings ask, for items without that much history, so it is less sure. vendor_price: what any vendor pays, so the gain is certain. Nobody promises that an item sells.`;

const CHANGES = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

function dealView(deal: StoredDeal) {
  return {
    measuredAgainst: MEASURE[deal.kind],
    unitPrice: money(deal.from),
    ...(deal.upTo > deal.from ? { upToUnitPrice: money(deal.upTo) } : {}),
    worth: money(deal.worth),
    belowPercent: deal.off,
    buy: { units: deal.units, auctions: deal.auctions, cost: money(deal.cost) },
    gain: money(deal.gain),
    history: { days: deal.days, daysNeeded: DEAL_RULE.minDays, usualUnitPrice: money(deal.usual) },
    ...(deal.vendorPays !== null ? { vendorPays: money(deal.vendorPays) } : {}),
  };
}

function watchView(w: Watch) {
  return {
    watchId: w.id,
    item: itemRef({ ...w, id: w.itemId }),
    variant: w.suffixId === null ? "any" : { suffixId: w.suffixId, variant: variantLabel(w.suffixId, w.suffixName) },
    wants: w.target === null ? "any deal" : { unitPriceAtMost: money(w.target) },
    qualifies: w.hits.length > 0,
    new: w.isNew,
    lowest: w.lowest ? { suffixId: w.lowest.suffixId, ...money(w.lowest.unitPrice) } : null,
    ...(w.atTarget ? { buy: { units: w.atTarget.units, cost: money(w.atTarget.cost) } } : {}),
    ...(w.deal ? { deal: { suffixId: w.deal.suffixId, ...dealView(w.deal) } } : {}),
    ...matchesView(w),
  };
}

export function registerDealTools(server: McpServer, db: Database): void {
  const copper = z.number().int().min(0).max(99_999_999_999).optional();
  const level = z.number().int().min(0).max(100).optional();

  server.registerTool(
    "auctions_find_deals",
    {
      title: "Find deals on the auction house",
      description: `The listings in a market's newest data that ask well below what the item is worth, best first, one page at a time. ${NOTE}`,
      inputSchema: {
        market: marketArg,
        query: z.string().min(1).max(64).optional().describe("Part of an item name, or an item id."),
        measuredAgainst: z.enum(DEAL_KINDS.map((kind) => MEASURE[kind]) as [string, ...string[]]).optional().describe("Only deals of one kind."),
        category: z.string().min(1).max(80).optional().describe('Item category as in auctions_browse, e.g. "Trade Goods". "none" for items whose category is unknown.'),
        subcategory: z.string().min(1).max(80).optional().describe('Subcategory, e.g. "Herb" of "Trade Goods".'),
        quality: z.array(z.enum(QUALITIES)).min(1).max(QUALITIES.length).optional().describe("Item qualities to include."),
        minLevel: level.describe("Required character level, at least."),
        maxLevel: level.describe("Required character level, at most. Items that need none count as 0."),
        maxPrice: copper.describe("Price per unit in copper, at most, for every unit of a deal. A deal with a dearer unit is left out, not cut down."),
        maxCost: copper.describe("What buying all of a deal costs in copper, at most: the player's budget."),
        minGain: copper.describe("Gain of the whole deal in copper, at least. 5 gold is 50000."),
        sort: z.enum(Object.keys(SORTS) as [SortName, ...SortName[]]).optional().describe('Default "most_gain". The price orders go by unitPrice.'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(DEAL_TOOL_LIMITS.dealsMax)
          .optional()
          .describe(`Deals per page: at most ${DEAL_TOOL_LIMITS.dealsMax}, default ${DEAL_TOOL_LIMITS.dealsDefault}.`),
        page: pageArg(DEAL_TOOL_LIMITS.pageMax),
      },
      annotations: READ_ONLY,
    },
    async (args) => {
      const reversed = reversedRange(["minLevel", args.minLevel, "maxLevel", args.maxLevel]);
      if (reversed) return fail(reversed);
      const market = await resolveMarket(db, args.market);
      if (!market) return fail(UNKNOWN_MARKET);
      const { categories } = await listAuctionCategories(db, market.id);
      const category = findCategory(categories, args.category, args.subcategory);
      if (category !== null && typeof category === "object" && "error" in category) return fail(category.error);
      const sort: SortName = args.sort ?? "most_gain";
      const limit = args.limit ?? DEAL_TOOL_LIMITS.dealsDefault;
      const [result, days] = await Promise.all([
        listDeals(db, {
          marketId: market.id,
          sort: SORTS[sort],
          page: args.page,
          pageSize: limit,
          filters: {
            query: args.query,
            kind: DEAL_KINDS.find((kind) => MEASURE[kind] === args.measuredAgainst),
            category,
            qualities: args.quality?.map((q) => QUALITIES.indexOf(q)),
            levelMin: args.minLevel || null,
            levelMax: args.maxLevel,
            priceMax: args.maxPrice,
            costMax: args.maxCost,
            gainMin: args.minGain,
          },
        }),
        countPriceDays(db, market.id),
      ]);
      if (!result) return fail({ reason: "no_data", message: `${market.label} has no Blizzard data yet, so there are no deals to find.`, fields: ["market"], useTool: "auctions_list_markets" });
      const place = pageView({ asked: args.page, total: result.total, pages: result.pages, limit, dataAt: result.snapshot.dataAt }, { page: DEAL_TOOL_LIMITS.pageMax, limit: DEAL_TOOL_LIMITS.dealsMax });
      if ("error" in place) return fail(place.error);
      mcpLog("tool", { name: "auctions_find_deals", results: result.rows.length });
      return ok({
        market: market.slug,
        source: "Blizzard",
        dataAt: result.snapshot.dataAt.toISOString(),
        dataAgeHours: hoursSince(result.snapshot.dataAt),
        note: NOTE,
        ...(days < DEAL_RULE.minDays
          ? { history: `This market has ${days} of the ${DEAL_RULE.minDays} days of prices that a usual price needs, so nothing is measured against one yet.` }
          : {}),
        sort,
        ...place,
        ...(result.unknown > 0 ? { leftOut: `${result.unknown} more deals whose category, level or quality is unknown` } : {}),
        deals: result.rows.map((row) => ({
          item: { ...itemRef({ ...row, id: row.itemId }), category: row.category, requiredLevel: row.requiredLevel },
          suffixId: row.suffixId,
          ...(row.suffixId !== 0 ? { variant: variantLabel(row.suffixId, row.suffixName) } : {}),
          ...dealView(row),
        })),
      });
    },
  );

  server.registerTool(
    "auctions_get_watchlist",
    {
      title: "See your watchlist",
      description: `The signed-in user's own watchlist, at most ${WATCH_LIMITS.perPerson} items: what each watch wants, the lowest price now, and whether it qualifies. What is new since the user last looked comes first, then what else qualifies. new: true means neither the site nor an agent has shown it to the user yet. After telling the user about some, call auctions_mark_watchlist_seen with the seenKey of each, so nobody tells them twice. Where several variants of an item qualify, matches names them, new ones first, at most ${WATCH_LIMITS.named}; moreMatches counts the rest, which stay new. ${NOTE}`,
      inputSchema: { market: marketArg, onlyQualifying: z.boolean().optional().describe("Leave out watches that nothing qualifies for right now.") },
      annotations: READ_ONLY,
    },
    async ({ market, onlyQualifying }, extra) => {
      const who = caller(extra.authInfo);
      if (!who) return fail(NOT_SIGNED_IN);
      const found = await resolveMarket(db, market);
      if (!found) return fail(UNKNOWN_MARKET);
      const watches = await listWatches(db, { userId: who.userId, marketId: found.id });
      const qualifying = watches.filter((w) => w.hits.length > 0);
      mcpLog("tool", { name: "auctions_get_watchlist", results: watches.length });
      return ok({
        market: found.slug,
        source: "Blizzard",
        asOf: found.latestBlizzardAt?.toISOString() ?? null,
        dataAgeHours: hoursSince(found.latestBlizzardAt),
        note: NOTE,
        watching: watches.length,
        qualifying: qualifying.length,
        new: watches.filter((w) => w.isNew).length,
        watches: (onlyQualifying ? qualifying : watches).map(watchView),
      });
    },
  );

  server.registerTool(
    "auctions_watch_item",
    {
      title: "Watch an item",
      description:
        "Puts an item on the signed-in user's watchlist, or changes its target price. With maxUnitPrice the watch qualifies at that price per unit or less; without it, when the item is a deal. It only watches: nothing is bought. Needs permission to change the user's own data.",
      inputSchema: {
        itemId: z.number().int().positive().max(2_147_483_647).describe("The game's item id, from auctions_search_items."),
        suffixId: z.number().int().optional().describe("One variant (its suffix id). Omitted watches the item in any variant."),
        maxUnitPrice: z.number().int().min(1).max(WATCH_LIMITS.target).optional().describe("Target price per unit in copper. 5 gold is 50000. Omitted: any deal."),
        market: marketArg,
      },
      annotations: CHANGES,
    },
    async ({ itemId, suffixId, maxUnitPrice, market }, extra) => {
      const who = caller(extra.authInfo);
      if (!who?.scopes.includes("personal")) return refused("auctions_watch_item");
      const found = await resolveMarket(db, market);
      if (!found) return fail(UNKNOWN_MARKET);
      const result = await saveWatch(db, { userId: who.userId, marketId: found.id, itemId, suffixId: suffixId ?? null, target: maxUnitPrice ?? null });
      if (result.status === "unknown_item") {
        return fail({
          reason: "not_found",
          message: `Nobody has seen item ${itemId}${suffixId === undefined ? "" : ` with suffix id ${suffixId}`} in ${found.label}. Use auctions_search_items to find one.`,
          fields: suffixId === undefined ? ["itemId"] : ["itemId", "suffixId"],
          useTool: "auctions_search_items",
        });
      }
      if (result.status === "full") return fail({ reason: "limit_reached", message: `The watchlist holds ${WATCH_LIMITS.perPerson} items at most. Remove one first.`, useTool: "auctions_unwatch_item" });
      if (result.status !== "saved") return fail({ reason: "invalid_input", message: "maxUnitPrice is not a price.", fields: ["maxUnitPrice"] });
      mcpLog("tool", { name: "auctions_watch_item", results: 1 });
      const watch = (await listWatches(db, { userId: who.userId, marketId: found.id })).find((w) => w.id === result.id);
      return ok({ market: found.slug, watch: watch ? watchView(watch) : { watchId: result.id } });
    },
  );

  server.registerTool(
    "auctions_unwatch_item",
    {
      title: "Stop watching an item",
      description: "Takes one watch off the signed-in user's watchlist. Needs permission to change the user's own data.",
      inputSchema: { watchId: z.uuid().describe("From auctions_get_watchlist.") },
      annotations: { ...CHANGES, destructiveHint: true },
    },
    async ({ watchId }, extra) => {
      const who = caller(extra.authInfo);
      if (!who?.scopes.includes("personal")) return refused("auctions_unwatch_item");
      const removed = await removeWatch(db, { userId: who.userId, id: watchId });
      mcpLog("tool", { name: "auctions_unwatch_item", results: removed ? 1 : 0 });
      return removed ? ok({ removed: watchId }) : fail({ reason: "not_found", message: "There is no such watch on your watchlist.", fields: ["watchId"], useTool: "auctions_get_watchlist" });
    },
  );

  server.registerTool(
    "auctions_mark_watchlist_seen",
    {
      title: "Mark the watchlist as seen",
      description:
        "Records which matches on their watchlist the user has been told about, so neither the site nor an agent calls the same listings new again. Call it after telling them, with the seenKey that auctions_get_watchlist or auctions_watch_item gave for each. It covers what those answers named and nothing that came later; a key works for a day. Needs permission to change the user's own data.",
      inputSchema: { seenKeys: seenKeysArg },
      annotations: CHANGES,
    },
    async ({ seenKeys }, extra) => {
      const who = caller(extra.authInfo);
      if (!who?.scopes.includes("personal")) return refused("auctions_mark_watchlist_seen");
      const shown = [...new Set(seenKeys)].map(readSeenKey);
      const seen = await markWatchesSeen(db, { userId: who.userId, shown: shown.filter((w) => w !== null) });
      mcpLog("tool", { name: "auctions_mark_watchlist_seen", results: seen });
      if (seen === 0) return fail({ reason: "outdated", message: NOTHING_SEEN, fields: ["seenKeys"], useTool: "auctions_get_watchlist" });
      // An unreadable key held at least one match.
      const notSeen = shown.reduce((sum, w) => sum + (w?.hits.length ?? 1), 0) - seen;
      return ok({ seen, ...(notSeen > 0 ? { notSeen, why: NOT_SEEN } : {}) });
    },
  );
}

function refused(name: string) {
  mcpLog("tool_refused", { name, reason: "insufficient_scope" });
  return fail(noPersonalScope("/auctions/watchlist"));
}
