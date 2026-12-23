import * as z from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Database } from "@wow/db";
import { QUOTE_LIMITS, quoteShoppingList, variantLabel, type Quote, type QuoteLine, type ShoppingQuote, type VariantOnOffer } from "@wow/auctions";
import { mcpLog } from "../log.js";
import { marketArg, resolveMarket, UNKNOWN_MARKET } from "./auctions.js";
import { fail, hoursSince, itemRef, money, ok, READ_ONLY } from "./shared.js";

// What a number of units costs now, for a whole shopping list (ADR-014).

const NOTE =
  'Asking prices in copper (1g = 100s = 10000c), not sale prices, as listed at dataAt; listings can be gone since. When source is "Blizzard", say "Source: Blizzard". Goods that stack are bought by the unit: any number, cheapest first, also part of what is listed at a price. Gear, recipes and bags are one per auction, so several are several purchases. Auctions with only a bid do not count.';

const STATUSES =
  "status per item: available; short (fewer listed than asked: cost is for all units there are, missing says how many lack); not_listed; choose_variant (listed with several suffixes, which are different goods and never added up: ask again with a suffixId); choose_item (several items have that name: ask again with an id); unknown_item (no such name or id; similar may help).";

const SOURCES: Record<ShoppingQuote["source"], string> = { blizzard: "Blizzard", upload: "uploaded scan", seed: "sample data" };

const variantView = (v: { suffixId: number; suffixName: string | null }) => ({ suffixId: v.suffixId, variant: variantLabel(v.suffixId, v.suffixName) });

function variantsView(variants: VariantOnOffer[]) {
  const shown = variants.slice(0, QUOTE_LIMITS.variants);
  return {
    variants: shown.map((v) => ({ ...variantView(v), listed: v.listed, lowestUnitPrice: money(v.lowest) })),
    ...(variants.length > shown.length ? { variantsNotShown: variants.length - shown.length } : {}),
  };
}

function quoteView({ listed, cost, missing, prices, notShown, moreMayBeListed }: Quote) {
  return {
    listed,
    units: cost.units,
    missing,
    cost: money(cost.total),
    averageUnitPrice: money(Math.round(cost.total / cost.units)),
    highestUnitPrice: money(cost.dearest),
    prices: prices.map((p) => ({ ...money(p.unitPrice), listed: p.quantity, buy: p.buy })),
    pricesNotShown: notShown,
    ...(moreMayBeListed ? { moreMayBeListed } : {}),
  };
}

function lineView(line: QuoteLine) {
  const { status, quantity } = line;
  switch (line.status) {
    case "available":
    case "short":
      return { item: itemRef(line.item), ...(line.suffixId === 0 ? { suffixId: 0 } : variantView(line)), quantity, status, ...quoteView(line.quote) };
    case "choose_variant":
      return { item: itemRef(line.item), quantity, status, ...variantsView(line.variants) };
    case "not_listed":
      return {
        item: itemRef(line.item),
        ...(line.suffixId === null ? {} : variantView({ suffixId: line.suffixId, suffixName: line.suffixName })),
        quantity,
        status,
        ...(line.variants.length > 0 ? variantsView(line.variants) : {}),
      };
    default:
      return { asked: line.asked, quantity, status, similar: line.similar.map(itemRef) };
  }
}

export function registerQuoteTool(server: McpServer, db: Database): void {
  server.registerTool(
    "auctions_price_quantity",
    {
      title: "Price a quantity or a shopping list",
      description: `What buying a number of units costs right now and how much is listed at each price, for up to ${QUOTE_LIMITS.items} items in one call. The cost walks up the listings from the cheapest. prices lists the stock cheapest first: units listed at each price and how many of them the purchase takes; pricesNotShown sums up the prices left out, which cost always includes. total adds up every item that has a cost; totalIsComplete is false when any is short or has none. Naming the same thing twice makes one line with both quantities. moreMayBeListed means that only the cheapest prices were read and dearer units may exist. ${STATUSES} ${NOTE}`,
      inputSchema: {
        items: z
          .array(
            z.object({
              item: z
                .union([z.number().int().positive().max(2_147_483_647), z.string().min(1).max(64)])
                .describe('Item id, or the whole item name without a suffix, e.g. 13463 or "Dreamfoil".'),
              quantity: z.number().int().min(1).max(QUOTE_LIMITS.quantity).describe("Units to buy."),
              suffixId: z
                .number()
                .int()
                .min(0)
                .max(2_147_483_647)
                .optional()
                .describe("For gear with random suffixes: the variant's suffix id (bonus id). Leave it out to get the listed variants."),
            }),
          )
          .min(1)
          .max(QUOTE_LIMITS.items)
          .describe(`What to buy, at most ${QUOTE_LIMITS.items} items.`),
        market: marketArg,
        prices: z
          .number()
          .int()
          .min(0)
          .max(QUOTE_LIMITS.prices)
          .optional()
          .describe(`Prices to list per item: at most ${QUOTE_LIMITS.prices}, default ${QUOTE_LIMITS.pricesDefault}, 0 for the cost only.`),
      },
      annotations: READ_ONLY,
    },
    async ({ items, market, prices }) => {
      const found = await resolveMarket(db, market);
      if (!found) return fail(UNKNOWN_MARKET);
      const quote = await quoteShoppingList(db, { marketId: found.id, items, show: prices });
      if (!quote) return fail({ reason: "no_data", message: `${found.label} has no auction prices yet.`, fields: ["market"], useTool: "auctions_list_markets" });
      mcpLog("tool", { name: "auctions_price_quantity", results: quote.lines.length });
      return ok({
        market: found.slug,
        source: SOURCES[quote.source],
        sampleData: quote.source === "seed",
        dataAt: quote.asOf.toISOString(),
        dataAgeHours: hoursSince(quote.asOf),
        note: NOTE,
        total: money(quote.total),
        totalIsComplete: quote.complete,
        items: quote.lines.map(lineView),
      });
    },
  );
}
