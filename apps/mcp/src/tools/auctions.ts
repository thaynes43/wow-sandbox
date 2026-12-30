import * as z from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Database } from "@wow/db";
import {
  BLIZZARD_LIMITS,
  DEFAULT_MARKET_SLUG,
  findItemDetails,
  findMarket,
  getBlizzardItemHistory,
  getBlizzardItemPrices,
  getItem,
  getItemHistory,
  getItemOverview,
  getItemPrices,
  getUsualPrices,
  listMarkets,
  searchItems,
  USUAL_PRICE,
  variantLabel,
  type ItemDetailsResult,
  type MarketSummary,
} from "@wow/auctions";
import { mcpLog } from "../log.js";
import type { Problem } from "./errors.js";
import { fail, hoursSince, itemRef, money, nameSource, ok, READ_ONLY } from "./shared.js";

// The auction house tool family. Every name starts with `auctions_` so other
// tool families can sit beside it on the one /mcp server. All read-only; every
// result is bounded by the caps below. Prices come from two sources that never
// mix, and every price says which: Blizzard's auction API ("Blizzard", the
// newest data and up to 30 days of history, ADR-003) or uploaded scans.

export const AUCTION_TOOL_LIMITS = {
  searchMax: 25,
  searchDefault: 10,
  historyPointsMax: 200,
  historyPointsDefault: 60,
  historyDaysMax: 365,
  historyDaysDefault: 30,
} as const;

const PRICE_NOTE =
  "Asking prices per unit in copper (1g = 100s = 10000c), not sale prices. `blizzard` prices come from Blizzard's auction API (source: Blizzard); `scan` prices come from uploaded auction house scans. Variants are keyed by suffix id, which is the item's bonus id (0 for none).";

const BLIZZARD = "Blizzard";

export const marketArg = z
  .string()
  .regex(/^[a-z0-9-]{1,64}$/)
  .optional()
  .describe(`Market slug from auctions_list_markets, e.g. "${DEFAULT_MARKET_SLUG}". Defaults to ${DEFAULT_MARKET_SLUG}.`);

const itemIdArg = z.number().int().positive().max(2_147_483_647).describe("The game's item id.");

function marketView(market: MarketSummary) {
  return {
    slug: market.slug,
    label: market.label,
    region: market.region,
    ruleset: market.ruleset,
    faction: market.faction,
    latestScanAt: market.latestScanAt?.toISOString() ?? null,
    latestScanAgeHours: hoursSince(market.latestScanAt),
    sampleData: market.latestScanSource === "seed",
    blizzard: market.latestBlizzardAt
      ? { source: BLIZZARD, dataAt: market.latestBlizzardAt.toISOString(), dataAgeHours: hoursSince(market.latestBlizzardAt) }
      : null,
  };
}

const NOT_KNOWN = {
  no_record: "Blizzard has no record of this item, so its stats, effects and needs are not known.",
  not_yet: "Blizzard has not been asked about this item yet, so its stats, effects and needs are missing.",
};

/** The tooltip from Blizzard, or the little other sources know about the item. */
function detailsView(result: ItemDetailsResult) {
  if (result.status === "found") return { source: BLIZZARD, ...result };
  if (!result.known) return { status: result.status, known: null };
  const { namedBy, ...known } = result.known;
  return { status: result.status, known: { ...known, source: nameSource(namedBy) ?? nameSource("game"), note: NOT_KNOWN[result.status] } };
}

export async function resolveMarket(db: Database, slug: string | undefined): Promise<MarketSummary | null> {
  return findMarket(db, slug ?? DEFAULT_MARKET_SLUG);
}

export const UNKNOWN_MARKET: Problem = {
  reason: "not_found",
  message: "Unknown market. Call auctions_list_markets for the valid slugs.",
  fields: ["market"],
  useTool: "auctions_list_markets",
};

export const unknownItem = (itemId: number): Problem => ({
  reason: "not_found",
  message: `No item with id ${itemId}. Use auctions_search_items to find one.`,
  fields: ["itemId"],
  useTool: "auctions_search_items",
});

export function registerAuctionTools(server: McpServer, db: Database): void {
  server.registerTool(
    "auctions_list_markets",
    {
      title: "List auction markets",
      description:
        "List the auction house markets (region, ruleset and faction; Forever has no realms) with the time of each one's newest Blizzard data and latest scan.",
      inputSchema: {},
      annotations: READ_ONLY,
    },
    async () => {
      const markets = await listMarkets(db);
      mcpLog("tool", { name: "auctions_list_markets", results: markets.length });
      return ok({ markets: markets.map(marketView) });
    },
  );

  server.registerTool(
    "auctions_search_items",
    {
      title: "Search auction items",
      description: `Find items by name or id. Each hit carries its lowest per-unit buyout in the market's newest Blizzard data and in the latest scan that listed it. An item nobody can name yet is called "Item <id>". ${PRICE_NOTE}`,
      inputSchema: {
        query: z.string().min(1).max(64).describe("Part of an item name, or an item id."),
        market: marketArg,
        limit: z
          .number()
          .int()
          .min(1)
          .max(AUCTION_TOOL_LIMITS.searchMax)
          .optional()
          .describe(`At most ${AUCTION_TOOL_LIMITS.searchMax}; default ${AUCTION_TOOL_LIMITS.searchDefault}.`),
      },
      annotations: READ_ONLY,
    },
    async ({ query, market, limit }) => {
      const found = await resolveMarket(db, market);
      if (!found) return fail(UNKNOWN_MARKET);
      const max = Math.min(limit ?? AUCTION_TOOL_LIMITS.searchDefault, AUCTION_TOOL_LIMITS.searchMax);
      const hits = await searchItems(db, { query, marketId: found.id, limit: max });
      mcpLog("tool", { name: "auctions_search_items", results: hits.length });
      return ok({
        market: found.slug,
        note: PRICE_NOTE,
        items: hits.map((hit) => ({
          ...itemRef(hit),
          blizzard: hit.blizzardDataAt
            ? { source: BLIZZARD, lowestUnitBuyout: money(hit.blizzardLowestUnitBuyout), dataAt: hit.blizzardDataAt.toISOString() }
            : null,
          scan: hit.lastSeenAt
            ? {
                lowestUnitBuyout: money(hit.lowestUnitBuyout),
                scannedAt: hit.lastSeenAt.toISOString(),
                sampleData: found.latestScanSource === "seed",
                variants: hit.variantCount,
              }
            : null,
        })),
      });
    },
  );

  server.registerTool(
    "auctions_get_item_price",
    {
      title: "Get an item's latest price",
      description: `An item's newest prices in one market, per variant (suffix id = bonus id): from Blizzard's newest data (lowest and median per-unit buyout, auctions, quantity, data time, and \`usual\`: the median of each day's lowest price over the last ${USUAL_PRICE.days} days, with how many of them it rests on) and from the latest scan that listed it. \`details\` is the item's tooltip from Blizzard: type, stats, effects and needs, and for a recipe what it makes and its materials; a random bonus is not part of it. For an item Blizzard has no record of, \`details.known\` has its name, kind, slot and levels from other sources. ${PRICE_NOTE}`,
      inputSchema: { itemId: itemIdArg, market: marketArg },
      annotations: READ_ONLY,
    },
    async ({ itemId, market }) => {
      const found = await resolveMarket(db, market);
      if (!found) return fail(UNKNOWN_MARKET);
      const item = await getItemOverview(db, itemId, found.id);
      if (!item) return fail(unknownItem(itemId));
      const [details, blizzard, prices, scanItem, usual] = await Promise.all([
        findItemDetails(db, itemId),
        getBlizzardItemPrices(db, { itemId, marketId: found.id }),
        getItemPrices(db, { itemId, marketId: found.id }),
        getItem(db, itemId),
        getUsualPrices(db, { marketId: found.id, itemIds: [itemId] }),
      ]);
      const usualView = (suffixId: number) => {
        const known = usual.find((u) => u.suffixId === suffixId);
        return known ? { ...money(known.unitPrice), days: known.days } : null;
      };
      mcpLog("tool", { name: "auctions_get_item_price", results: (blizzard?.variants.length ?? 0) + prices.length });
      return ok({
        item: itemRef(item),
        details: detailsView(details),
        market: found.slug,
        note: PRICE_NOTE,
        blizzard: blizzard
          ? {
              source: BLIZZARD,
              dataAt: blizzard.snapshot.dataAt.toISOString(),
              dataAgeHours: hoursSince(blizzard.snapshot.dataAt),
              variants: blizzard.variants.map((v) => ({
                suffixId: v.suffixId,
                variant: variantLabel(v.suffixId, item.variants.find((x) => x.suffixId === v.suffixId)?.suffixName ?? null),
                auctions: v.auctions,
                quantity: v.quantity,
                minUnitBuyout: money(v.minUnitBuyout),
                medianUnitBuyout: money(v.medianUnitBuyout),
                usual: usualView(v.suffixId),
              })),
            }
          : null,
        scan: {
          variants: prices.map((p) => ({
            suffixId: p.suffixId,
            suffixName: p.suffixName,
            scannedAt: p.scannedAt.toISOString(),
            scanAgeHours: hoursSince(p.scannedAt),
            sampleData: p.source === "seed",
            completeScan: p.complete,
            auctions: p.auctions,
            quantity: p.quantity,
            minUnitBuyout: money(p.minUnitBuyout),
            medianUnitBuyout: money(p.medianUnitBuyout),
            minUnitBid: money(p.minUnitBid),
          })),
          unseenVariants: (scanItem?.variants ?? [])
            .filter((v) => !prices.some((p) => p.suffixId === v.suffixId))
            .map((v) => ({ suffixId: v.suffixId, suffixName: v.suffixName })),
        },
      });
    },
  );

  server.registerTool(
    "auctions_get_item_history",
    {
      title: "Get an item's price history",
      description: `History of one item variant in one market, oldest first, from one source: "blizzard" (fresh Blizzard observations, normally hourly, retained for up to 29 days and 12 hours; gaps when nothing changed or a fetch failed) or "scans" (uploaded full scans; gaps when nobody scanned). Keeps the newest requested points, so truncated=true means older points in the requested window were omitted. Includes the lowest and highest minimum buyout among the returned points (for all-time records use auctions_get_item_records). ${PRICE_NOTE}`,
      inputSchema: {
        itemId: itemIdArg,
        suffixId: z
          .number()
          .int()
          .optional()
          .describe("The variant's suffix id (bonus id) from auctions_get_item_price; omitted means no suffix, or the first variant."),
        market: marketArg,
        source: z.enum(["blizzard", "scans"]).optional().describe('Which prices: "blizzard" (default) or "scans".'),
        days: z
          .number()
          .int()
          .min(1)
          .max(AUCTION_TOOL_LIMITS.historyDaysMax)
          .optional()
          .describe(
            `Look back this many days; default ${AUCTION_TOOL_LIMITS.historyDaysDefault}. Blizzard history stops at ${BLIZZARD_LIMITS.historyDaysMax}.`,
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(AUCTION_TOOL_LIMITS.historyPointsMax)
          .optional()
          .describe(`At most ${AUCTION_TOOL_LIMITS.historyPointsMax} points, newest kept; default ${AUCTION_TOOL_LIMITS.historyPointsDefault}.`),
      },
      annotations: READ_ONLY,
    },
    async ({ itemId, suffixId, market, source, days, limit }) => {
      const found = await resolveMarket(db, market);
      if (!found) return fail(UNKNOWN_MARKET);
      const item = await getItemOverview(db, itemId, found.id);
      if (!item) return fail(unknownItem(itemId));
      // A named suffix id is used as given (the variant list is capped); an
      // omitted one means no suffix, else the first variant.
      const variant =
        suffixId !== undefined && suffixId !== 0
          ? (item.variants.find((v) => v.suffixId === suffixId) ?? { suffixId, suffixName: null })
          : (item.variants.find((v) => v.suffixId === 0) ?? item.variants[0]);
      if (!variant) return fail({ reason: "no_data", message: `Item ${itemId} has no variant in this market.`, fields: ["itemId", "market"] });
      const base = {
        item: itemRef(item),
        variant: { suffixId: variant.suffixId, variant: variantLabel(variant.suffixId, variant.suffixName) },
        market: found.slug,
        note: PRICE_NOTE,
      };
      const range = (r: { lowest: { copper: number; at: Date } | null; highest: { copper: number; at: Date } | null }) => ({
        lowestMinUnitBuyout: r.lowest ? { ...money(r.lowest.copper), at: r.lowest.at.toISOString() } : null,
        highestMinUnitBuyout: r.highest ? { ...money(r.highest.copper), at: r.highest.at.toISOString() } : null,
      });
      const points = Math.min(limit ?? AUCTION_TOOL_LIMITS.historyPointsDefault, AUCTION_TOOL_LIMITS.historyPointsMax);
      const window = Math.min(days ?? AUCTION_TOOL_LIMITS.historyDaysDefault, AUCTION_TOOL_LIMITS.historyDaysMax);

      if ((source ?? "blizzard") === "blizzard") {
        const history = await getBlizzardItemHistory(db, {
          itemId,
          suffixId: variant.suffixId,
          marketId: found.id,
          days: window,
          limit: points,
        });
        mcpLog("tool", { name: "auctions_get_item_history", results: history.points.length });
        return ok({
          ...base,
          source: BLIZZARD,
          days: history.days,
          truncated: history.truncated,
          rangeInReturnedPoints: range(history.range),
          points: history.points.map((p) => ({
            dataAt: p.at.toISOString(),
            minUnitBuyout: p.minUnitBuyout,
            medianUnitBuyout: p.medianUnitBuyout,
            quantity: p.quantity,
            auctions: p.auctions,
          })),
        });
      }

      const history = await getItemHistory(db, { itemId, suffixId: variant.suffixId, marketId: found.id, days: window, limit: points });
      mcpLog("tool", { name: "auctions_get_item_history", results: history.points.length });
      return ok({
        ...base,
        source: "scans",
        sampleData: found.latestScanSource === "seed",
        days: history.days,
        truncated: history.truncated,
        rangeInReturnedPoints: range(history.range),
        points: history.points.map((p) => ({
          scannedAt: p.scannedAt.toISOString(),
          minUnitBuyout: p.minUnitBuyout,
          medianUnitBuyout: p.medianUnitBuyout,
          quantity: p.quantity,
          auctions: p.auctions,
        })),
      });
    },
  );
}
