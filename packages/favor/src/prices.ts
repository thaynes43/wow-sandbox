import { getLatestPriceLevels } from "@wow/auctions";
import type { Database } from "@wow/db";
import { planFavor, pricedItemIds, type FavorPlan, type PlanRequest } from "./plan.js";

/** The plan with one market's newest prices. The page and the MCP tool both call this. */
export async function planForMarket(db: Database, marketId: number, request: PlanRequest): Promise<FavorPlan> {
  const prices = await getLatestPriceLevels(db, { marketId, itemIds: pricedItemIds(request) });
  return planFavor(request, prices);
}
