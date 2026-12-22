import * as z from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { Database } from "@wow/db";
import {
  DEFAULT_MARKET_SLUG,
  findMarket,
  formatMoney,
  getItem,
  getItemHistory,
  getItemPrices,
  listMarkets,
  searchItems,
  type MarketSummary,
} from "@wow/auctions";
import { mcpLog } from "../log.js";

// The auction house tool family. Every name starts with `auctions_` so other
// tool families can sit beside it on the one /mcp server. All read-only; every
// result is bounded by the caps below.

export const AUCTION_TOOL_LIMITS = {
  searchMax: 25,
  searchDefault: 10,
  historyPointsMax: 200,
  historyPointsDefault: 60,
  historyDaysMax: 365,
  historyDaysDefault: 30,
} as const;

const PRICE_NOTE = "Asking prices from auction house scans, in copper (1g = 100s = 10000c). They are not sale prices.";

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

const marketArg = z
  .string()
  .regex(/^[a-z0-9-]{1,64}$/)
  .optional()
  .describe(`Market slug from auctions_list_markets, e.g. "${DEFAULT_MARKET_SLUG}". Defaults to ${DEFAULT_MARKET_SLUG}.`);

const itemIdArg = z.number().int().positive().max(2_147_483_647).describe("The game's item id.");

function ok(body: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(body) }] };
}

function fail(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

function hoursSince(date: Date | null): number | null {
  return date ? Math.round(((Date.now() - date.getTime()) / 3_600_000) * 10) / 10 : null;
}

function money(copper: number | null): { copper: number; text: string } | null {
  return copper === null ? null : { copper, text: formatMoney(copper) };
}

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
  };
}

async function resolveMarket(db: Database, slug: string | undefined): Promise<MarketSummary | null> {
  return findMarket(db, slug ?? DEFAULT_MARKET_SLUG);
}

const UNKNOWN_MARKET = "Unknown market. Call auctions_list_markets for the valid slugs.";

export function registerAuctionTools(server: McpServer, db: Database): void {
  server.registerTool(
    "auctions_list_markets",
    {
      title: "List auction markets",
      description:
        "List the auction house markets (region, ruleset and faction; Forever has no realms) with the time of each one's latest scan.",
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
      description: `Find items by name or id. Each hit carries its lowest per-unit buyout in the market's latest scan that listed it. ${PRICE_NOTE}`,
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
          id: hit.id,
          name: hit.name,
          quality: hit.quality,
          variants: hit.variantCount,
          lowestUnitBuyout: money(hit.lowestUnitBuyout),
          lastSeenAt: hit.lastSeenAt?.toISOString() ?? null,
        })),
      });
    },
  );

  server.registerTool(
    "auctions_get_item_price",
    {
      title: "Get an item's latest price",
      description: `The latest scan result for each variant (random suffix) of an item in one market: lowest and median per-unit buyout, lowest bid, auctions, quantity and scan age. ${PRICE_NOTE}`,
      inputSchema: { itemId: itemIdArg, market: marketArg },
      annotations: READ_ONLY,
    },
    async ({ itemId, market }) => {
      const found = await resolveMarket(db, market);
      if (!found) return fail(UNKNOWN_MARKET);
      const item = await getItem(db, itemId);
      if (!item) return fail(`No item with id ${itemId}. Use auctions_search_items to find one.`);
      const prices = await getItemPrices(db, { itemId, marketId: found.id });
      mcpLog("tool", { name: "auctions_get_item_price", results: prices.length });
      return ok({
        item: { id: item.id, name: item.name, quality: item.quality },
        market: found.slug,
        note: PRICE_NOTE,
        variants: prices.map((p) => ({
          suffixId: p.suffixId,
          suffixName: p.suffixName,
          scannedAt: p.scannedAt.toISOString(),
          scanAgeHours: hoursSince(p.scannedAt),
          sampleData: p.source === "seed",
          auctions: p.auctions,
          quantity: p.quantity,
          minUnitBuyout: money(p.minUnitBuyout),
          medianUnitBuyout: money(p.medianUnitBuyout),
          minUnitBid: money(p.minUnitBid),
        })),
        unseenVariants: item.variants
          .filter((v) => !prices.some((p) => p.suffixId === v.suffixId))
          .map((v) => ({ suffixId: v.suffixId, suffixName: v.suffixName })),
      });
    },
  );

  server.registerTool(
    "auctions_get_item_history",
    {
      title: "Get an item's price history",
      description: `Per-scan history of one item variant in one market, oldest first, with the lowest and highest minimum buyout among the returned points (not all-time records). History has gaps when nobody scanned. ${PRICE_NOTE}`,
      inputSchema: {
        itemId: itemIdArg,
        suffixId: z
          .number()
          .int()
          .optional()
          .describe("The variant's suffix id from auctions_get_item_price; 0 or omitted means no suffix, or the first variant."),
        market: marketArg,
        days: z
          .number()
          .int()
          .min(1)
          .max(AUCTION_TOOL_LIMITS.historyDaysMax)
          .optional()
          .describe(`Look back this many days; default ${AUCTION_TOOL_LIMITS.historyDaysDefault}.`),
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
    async ({ itemId, suffixId, market, days, limit }) => {
      const found = await resolveMarket(db, market);
      if (!found) return fail(UNKNOWN_MARKET);
      const item = await getItem(db, itemId);
      if (!item) return fail(`No item with id ${itemId}. Use auctions_search_items to find one.`);
      const variant =
        suffixId !== undefined && suffixId !== 0
          ? item.variants.find((v) => v.suffixId === suffixId)
          : (item.variants.find((v) => v.suffixId === 0) ?? item.variants[0]);
      if (!variant) return fail(`Item ${itemId} has no variant with suffix id ${suffixId}.`);
      const history = await getItemHistory(db, {
        itemId,
        suffixId: variant.suffixId,
        marketId: found.id,
        days: Math.min(days ?? AUCTION_TOOL_LIMITS.historyDaysDefault, AUCTION_TOOL_LIMITS.historyDaysMax),
        limit: Math.min(limit ?? AUCTION_TOOL_LIMITS.historyPointsDefault, AUCTION_TOOL_LIMITS.historyPointsMax),
      });
      mcpLog("tool", { name: "auctions_get_item_history", results: history.points.length });
      return ok({
        item: { id: item.id, name: item.name, quality: item.quality },
        variant: { suffixId: variant.suffixId, suffixName: variant.suffixName },
        market: found.slug,
        days: history.days,
        truncated: history.truncated,
        note: PRICE_NOTE,
        rangeInReturnedPoints: {
          lowestMinUnitBuyout: history.range.lowest
            ? { ...money(history.range.lowest.copper), at: history.range.lowest.at.toISOString() }
            : null,
          highestMinUnitBuyout: history.range.highest
            ? { ...money(history.range.highest.copper), at: history.range.highest.at.toISOString() }
            : null,
        },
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
