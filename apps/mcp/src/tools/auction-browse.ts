import * as z from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Database } from "@wow/db";
import {
  browseAuctions,
  getNewestComparison,
  listAuctionCategories,
  RANKING,
  variantLabel,
  type BrowseRow,
  type BrowseSort,
} from "@wow/auctions";
import { mcpLog } from "../log.js";
import { findCategory, pageArg, pageView, reversedRange } from "./auction-lists.js";
import { marketArg, resolveMarket, UNKNOWN_MARKET } from "./auctions.js";
import { fail, hoursSince, itemRef, money, ok, READ_ONLY } from "./shared.js";

// The auction browser as one tool: the page's query with the page's filters
// and orders (ADR-006), one bounded page at a time.

export const BROWSE_TOOL_LIMITS = { itemsMax: 50, itemsDefault: 20, pageMax: 1000 } as const;

const SORTS = {
  dropped_most: { by: "change", descending: false },
  rose_most: { by: "change", descending: true },
  furthest_below_median: { by: "gap", descending: true },
  most_listed: { by: "listed", descending: true },
  fewest_listed: { by: "listed", descending: false },
  price_low_first: { by: "price", descending: false },
  price_high_first: { by: "price", descending: true },
  median_low_first: { by: "median", descending: false },
  median_high_first: { by: "median", descending: true },
  name: { by: "name", descending: false },
} as const satisfies Record<string, BrowseSort>;
type SortName = keyof typeof SORTS;

export const QUALITIES = ["poor", "common", "uncommon", "rare", "epic", "legendary"] as const;

const NOTE = `Asking prices per unit in copper (1g = 100s = 10000c), not sale prices, from Blizzard's auction API (say "Source: Blizzard"). One entry per item: lowest and median cover all its variants. change and belowMedianPercent count auctions, not units, so one odd listing cannot move them: they go by the third-cheapest auction of the most listed variant, now against the compared data and against its middle auction. They are null with fewer than ${RANKING.minAuctions} auctions, and items with that few come last in a price order.`;

const NO_COMPARISON =
  "There is no Blizzard data from about a day earlier to compare with yet, so changes are unknown. Use another sort and no minChangePercent.";

function itemView(row: BrowseRow) {
  return {
    ...itemRef({ ...row, id: row.itemId }),
    category: row.category,
    subcategory: row.subcategory,
    requiredLevel: row.requiredLevel,
    variants: row.variants,
    auctions: row.auctions,
    quantity: row.quantity,
    lowestUnitBuyout: money(row.minUnitBuyout),
    medianUnitBuyout: money(row.medianUnitBuyout),
    change:
      row.change === null
        ? null
        : { percent: row.change, from: money(row.thirdUnitBuyoutBefore), to: money(row.thirdUnitBuyout), ...(row.variants > 1 ? { suffixId: row.leadSuffixId, variant: variantLabel(row.leadSuffixId, row.leadSuffixName) } : {}) },
    belowMedianPercent: row.gap,
  };
}

export function registerAuctionBrowseTool(server: McpServer, db: Database): void {
  const whole = (max: number) => z.number().int().min(0).max(max).optional();
  server.registerTool(
    "auctions_browse",
    {
      title: "Browse the auction house",
      description: `Everything on a market's auction house in Blizzard's newest data, filtered and sorted, one page at a time. For example: consumables under 5 gold that dropped most since yesterday is category "Consumable", maxPrice 50000, sort "dropped_most". comparison says what change is measured against and how many hours apart the two really are. ${NOTE}`,
      inputSchema: {
        market: marketArg,
        query: z.string().min(1).max(64).optional().describe("Part of an item name, or an item id."),
        category: z
          .string()
          .min(1)
          .max(80)
          .optional()
          .describe('Item category as in the game, e.g. "Consumable", "Trade Goods", "Weapon", or a subcategory such as "Potions". "none" for items whose category is unknown. A wrong name returns the valid ones.'),
        subcategory: z.string().min(1).max(80).optional().describe('Subcategory, e.g. "Herb" of "Trade Goods".'),
        quality: z.array(z.enum(QUALITIES)).min(1).max(QUALITIES.length).optional().describe("Item qualities to include."),
        minLevel: whole(100).describe("Required character level, at least."),
        maxLevel: whole(100).describe("Required character level, at most. Items that need none count as 0."),
        minPrice: whole(99_999_999_999).describe("Lowest asking price per unit in copper, at least."),
        maxPrice: whole(99_999_999_999).describe("Lowest asking price per unit in copper, at most. 5 gold is 50000."),
        minQuantity: whole(100_000_000).describe("Units listed, at least."),
        minChangePercent: z.number().min(0).max(100_000).optional().describe("Changed by at least this many percent, up or down."),
        sort: z
          .enum(Object.keys(SORTS) as [SortName, ...SortName[]])
          .optional()
          .describe('Default "dropped_most", or "most_listed" while there is nothing to compare with.'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(BROWSE_TOOL_LIMITS.itemsMax)
          .optional()
          .describe(`Items per page: at most ${BROWSE_TOOL_LIMITS.itemsMax}, default ${BROWSE_TOOL_LIMITS.itemsDefault}.`),
        page: pageArg(BROWSE_TOOL_LIMITS.pageMax),
      },
      annotations: READ_ONLY,
    },
    async (args) => {
      const reversed = reversedRange(["minLevel", args.minLevel, "maxLevel", args.maxLevel], ["minPrice", args.minPrice, "maxPrice", args.maxPrice]);
      if (reversed) return fail(reversed);
      const market = await resolveMarket(db, args.market);
      if (!market) return fail(UNKNOWN_MARKET);
      const [comparison, { categories }] = await Promise.all([getNewestComparison(db, market.id), listAuctionCategories(db, market.id)]);
      const category = findCategory(categories, args.category, args.subcategory);
      if (category !== null && typeof category === "object" && "error" in category) return fail(category.error);
      const sort: SortName = args.sort ?? (comparison ? "dropped_most" : "most_listed");
      if (!comparison && market.latestBlizzardAt && (SORTS[sort].by === "change" || args.minChangePercent)) {
        return fail({ reason: "no_data", message: NO_COMPARISON, fields: [...(SORTS[sort].by === "change" ? ["sort"] : []), ...(args.minChangePercent ? ["minChangePercent"] : [])] });
      }

      const limit = args.limit ?? BROWSE_TOOL_LIMITS.itemsDefault;
      const result = await browseAuctions(db, {
        marketId: market.id,
        sort: SORTS[sort],
        page: args.page,
        pageSize: limit,
        filters: {
          query: args.query,
          category,
          qualities: args.quality?.map((q) => QUALITIES.indexOf(q)),
          levelMin: args.minLevel || null,
          levelMax: args.maxLevel,
          priceMin: args.minPrice,
          priceMax: args.maxPrice,
          quantityMin: args.minQuantity,
          changeMin: args.minChangePercent || null,
        },
      });
      if (!result) {
        return fail({
          reason: "no_data",
          message: `${market.label} has no Blizzard data yet. auctions_search_items also covers uploaded scans.`,
          fields: ["market"],
          useTool: "auctions_search_items",
        });
      }
      const place = pageView({ asked: args.page, total: result.total, pages: result.pages, limit, dataAt: result.snapshot.dataAt }, { page: BROWSE_TOOL_LIMITS.pageMax, limit: BROWSE_TOOL_LIMITS.itemsMax });
      if ("error" in place) return fail(place.error);
      mcpLog("tool", { name: "auctions_browse", results: result.rows.length });
      return ok({
        market: market.slug,
        source: "Blizzard",
        dataAt: result.snapshot.dataAt.toISOString(),
        dataAgeHours: hoursSince(result.snapshot.dataAt),
        comparison: result.comparison ? { dataAt: result.comparison.dataAt.toISOString(), hoursEarlier: result.comparison.hours } : null,
        note: NOTE,
        sort,
        ...place,
        ...(result.unknown > 0 ? { leftOut: `${result.unknown} more items whose category, level or quality is unknown` } : {}),
        items: result.rows.map(itemView),
      });
    },
  );
}
