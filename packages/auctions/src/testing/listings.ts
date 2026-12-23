import type { Database } from "@wow/db";
import { buildDeals } from "../deals/build.js";
import type { FeedMarket } from "../feed/config.js";
import { ensureMarket, writeSnapshot } from "../feed/store.js";
import { Summarizer } from "../feed/summarize.js";

// A few made-up listings as one Blizzard snapshot, written by the feed's own
// code, for tests whose right answers are plain to see.

/** An item's single-unit auctions by price, optionally of one variant (its bonus id). */
export type Listing = [item: number, prices: number[], bonus?: number];

/** Listings of goods that stack: units and the price of one. */
export type Goods = [item: number, listings: [units: number, price: number][]];

export interface WriteListings {
  at: Date;
  listings: Listing[];
  goods?: Goods[];
  /** Region, ruleset and faction; the site's default market when left out. */
  market?: Omit<FeedMarket, "houseId">;
  /** Look for deals afterwards, as the feed does. Older snapshots of a history can do without. */
  deals?: boolean;
}

const NORMAL = { slug: "us-normal-alliance", region: "us", ruleset: "normal", rulesetId: 2, faction: "alliance" } as const;

export async function writeListings(db: Database, { at, listings, goods = [], market = NORMAL, deals = true }: WriteListings): Promise<{ marketId: number; snapshotId: number }> {
  const marketId = await ensureMarket(db, { ...market, houseId: 4001 });
  const summarizer = new Summarizer();
  summarizer.addAuctions(listings.flatMap(([id, prices, bonus]) => prices.map((buyout) => ({ item: { id, ...(bonus ? { bonus_lists: [bonus] } : {}) }, buyout, quantity: 1 }))));
  summarizer.addCommodities(goods.flatMap(([id, lots]) => lots.map(([quantity, unit_price]) => ({ item: { id }, quantity, unit_price }))));
  const summary = summarizer.finish();
  const snapshotId = await writeSnapshot(db, {
    marketId,
    houseId: 4001,
    fetchedAt: at,
    auctionsModifiedAt: at,
    commoditiesModifiedAt: at,
    auctionCount: summary.auctionCount,
    commodityCount: summary.commodityCount,
    skippedCount: 0,
    rows: summary.rows,
    levels: summary.levels,
  });
  if (deals) await buildDeals(db, { snapshotId, levels: summary.levels });
  return { marketId, snapshotId };
}
