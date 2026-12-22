import type { Database } from "@wow/db";
import { buildDeals } from "../deals/build.js";
import { purgeExpiredApiData } from "../queries.js";
import { BlizzardError, dynamicNamespace, type BlizzardClient, type JsonResult } from "./blizzard.js";
import type { FeedConfig, FeedMarket } from "./config.js";
import { lookUpItems } from "./items.js";
import {
  ensureMarket,
  listedNeedingLookup,
  previousSnapshot,
  storeItems,
  thinSnapshots,
  wantedNeedingLookup,
  writeSnapshot,
  type PreviousSnapshot,
} from "./store.js";
import { Summarizer, type Summary } from "./summarize.js";

// One feed run (ADR-003). For each configured market:
//   1. Ask for the house's auctions and commodities with If-Modified-Since
//      (Blizzard's Last-Modified from the newest snapshot). Both 304: nothing
//      changed, nothing is written.
//   2. Check the responses: the right house, the right faction, an auctions
//      list, few malformed listings, and not implausibly fewer listings than
//      the last snapshot. Any failure writes nothing, so the last good data
//      stays in place, and the run exits non-zero.
//   3. Summarise per item variant and write one snapshot in one transaction.
//   4. Find its deals, in a transaction of their own (ADR-010).
//   5. Thin old snapshots.
// Then, once per run: look up item names and details, the items the site's
// sections ask for before the listed ones, and purge expired API data.

export type Log = (event: string, fields?: Record<string, unknown>) => void;

export class FeedRejected extends Error {
  override name = "FeedRejected";
}

/** Share of listings that may be malformed before the whole response is refused. */
export const MAX_INVALID_SHARE = 0.01;

export interface MarketOutcome {
  market: string;
  status: "written" | "unchanged" | "failed";
  snapshotId?: number;
  error?: string;
  /** The prices are in, but looking for deals failed: none show until the next snapshot. */
  withoutDeals?: true;
}

export interface RunOptions {
  db: Database;
  client: BlizzardClient;
  config: Pick<FeedConfig, "markets" | "minListings" | "minRatio" | "ratioGraceHours" | "nameBudget" | "namePauseMs">;
  log: Log;
  /** Items to know about whether listed or not, most important first. The caller names them; the feed does not know why. */
  wantedItems?: readonly number[];
  /** What vendors ask for the goods they always sell, in copper by item id: nothing is worth more than that. */
  vendorSells?: ReadonlyMap<number, number>;
  now?: () => Date;
}

/** Item lookups stop this long after the run began, well inside the job's 15 minutes. */
export const LOOKUP_WINDOW_MS = 10 * 60 * 1000;

const mib = () => Math.round(process.memoryUsage().rss / 1048576);

function housePath(market: FeedMarket): string {
  return `/data/wow/ruleset/${market.rulesetId}/auctions/${market.houseId}`;
}

async function fetchList(
  client: BlizzardClient,
  market: FeedMarket,
  path: string,
  since: Date | null,
): Promise<JsonResult> {
  return client.get(market.region, path, dynamicNamespace(market.region), { ifModifiedSince: since });
}

function checkHouse(market: FeedMarket, body: unknown): unknown[] {
  const house = body as { id?: unknown; name?: unknown; auctions?: unknown } | null;
  if (house?.id !== market.houseId) throw new FeedRejected(`house ${market.houseId} answered with a different id`);
  const name = typeof house.name === "string" ? house.name : "";
  if (!name.toLowerCase().includes(market.faction)) {
    throw new FeedRejected(`house ${market.houseId} is "${name.slice(0, 60)}", but the market is ${market.faction}`);
  }
  if (!Array.isArray(house.auctions)) throw new FeedRejected(`house ${market.houseId} has no auctions list`);
  return house.auctions;
}

function checkCommodities(market: FeedMarket, body: unknown): unknown[] {
  const list = (body as { auctions?: unknown } | null)?.auctions;
  if (!Array.isArray(list)) throw new FeedRejected(`house ${market.houseId} commodities have no auctions list`);
  return list;
}

/** How far ahead of our clock a Last-Modified may be before it is not trusted. */
export const MAX_CLOCK_SKEW_MS = 10 * 60 * 1000;

/** Set when a drop below FEED_MIN_RATIO is accepted because the last good snapshot is stale. */
export interface RatioOverride {
  endpoints: ("auctions" | "commodities")[];
  hoursApart: number;
}

interface DataTimes {
  /** Trusted Last-Modified of each endpoint, or null. */
  auctionsAt: Date | null;
  commoditiesAt: Date | null;
  fetchedAt: Date;
}

/**
 * Refuses data that cannot be right. The ratio check compares with the last
 * good snapshot only while that snapshot is recent in Blizzard's own time:
 * for the endpoint that dropped, its Last-Modified must be less than
 * FEED_RATIO_GRACE_HOURS ahead of the last good snapshot's (the fetch times
 * stand in for a missing or untrusted header). A single bad response is
 * refused, and the next hourly update replaces it. A drop that lasts (every
 * update refused for the grace period) is accepted, because the baseline it
 * is measured against is then stale. Without this the feed would keep
 * refusing against the same old snapshot until it expired. Measuring each
 * endpoint on its own means a header that stops moving on the other endpoint
 * cannot hold a real drop back. The absolute minimums and the malformed and
 * multi-bonus checks always apply. No state beyond the last good snapshot is
 * needed, so it works the same in every new process.
 */
function checkPlausible(
  summary: Summary,
  previous: PreviousSnapshot | null,
  market: FeedMarket,
  config: RunOptions["config"],
  times: DataTimes,
): RatioOverride | null {
  const listings = summary.auctionCount + summary.commodityCount;
  if (summary.invalid > listings * MAX_INVALID_SHARE) {
    throw new FeedRejected(`${summary.invalid} of ${listings} listings are malformed`);
  }
  // A few auctions with more than one bonus id are left out and counted; many
  // would mean Blizzard changed the shape, and the listing key needs a decision.
  if (summary.multiBonus > summary.auctionCount * MAX_INVALID_SHARE) {
    throw new FeedRejected(`${summary.multiBonus} of ${summary.auctionCount} auctions carry more than one bonus id`);
  }
  // Each endpoint on its own, so an empty commodities list cannot hide behind a full auctions list.
  if (summary.auctionCount < config.minListings) {
    throw new FeedRejected(`only ${summary.auctionCount} auctions, fewer than the minimum of ${config.minListings}`);
  }
  if (summary.commodityCount < config.minListings) {
    throw new FeedRejected(`only ${summary.commodityCount} commodities, fewer than the minimum of ${config.minListings}`);
  }
  if (!previous || previous.houseId !== market.houseId) return null;
  const floor = (n: number) => Math.floor(n * config.minRatio);
  const hours = (now: Date | null, before: Date | null) =>
    ((now ?? times.fetchedAt).getTime() - (before ?? previous.fetchedAt).getTime()) / 3_600_000;
  const drops: { endpoint: "auctions" | "commodities"; message: string; hoursApart: number }[] = [];
  if (summary.auctionCount < floor(previous.auctionCount)) {
    drops.push({
      endpoint: "auctions",
      message: `only ${summary.auctionCount} auctions against ${previous.auctionCount} last time`,
      hoursApart: hours(times.auctionsAt, previous.auctionsModifiedAt),
    });
  }
  if (summary.commodityCount < floor(previous.commodityCount)) {
    drops.push({
      endpoint: "commodities",
      message: `only ${summary.commodityCount} commodities against ${previous.commodityCount} last time`,
      hoursApart: hours(times.commoditiesAt, previous.commoditiesModifiedAt),
    });
  }
  if (drops.length === 0) return null;
  const hoursApart = Math.min(...drops.map((d) => d.hoursApart));
  if (hoursApart < config.ratioGraceHours) {
    throw new FeedRejected(
      `${drops.map((d) => d.message).join("; ")} (accepted only once the last good data is ${config.ratioGraceHours} h old in Blizzard's time)`,
    );
  }
  return { endpoints: drops.map((d) => d.endpoint), hoursApart: Math.round(hoursApart * 10) / 10 };
}

async function fetchAndWrite(opts: RunOptions, market: FeedMarket, marketId: number): Promise<MarketOutcome> {
  const { db, client, config, log } = opts;
  const now = opts.now ?? (() => new Date());
  const previous = await previousSnapshot(db, marketId);
  const sameHouse = previous?.houseId === market.houseId;
  const fetchedAt = now();
  const started = Date.now();

  const auctionsPath = housePath(market);
  const commoditiesPath = `${auctionsPath}/commodities`;
  let auctions = await fetchList(client, market, auctionsPath, sameHouse ? previous!.auctionsModifiedAt : null);
  let commodities = await fetchList(client, market, commoditiesPath, sameHouse ? previous!.commoditiesModifiedAt : null);
  if (auctions.status === 304 && commodities.status === 304) {
    log("feed.unchanged", { market: market.slug, house: market.houseId, dataAt: previous?.auctionsModifiedAt?.toISOString() ?? null });
    return { market: market.slug, status: "unchanged", snapshotId: previous!.id };
  }
  // One side changed: a snapshot needs both, so fetch the other in full.
  if (auctions.status === 304) auctions = await fetchList(client, market, auctionsPath, null);
  if (commodities.status === 304) commodities = await fetchList(client, market, commoditiesPath, null);
  if (auctions.status !== 200 || commodities.status !== 200) throw new FeedRejected("unexpected response status");

  const summarizer = new Summarizer();
  summarizer.addAuctions(checkHouse(market, auctions.body));
  const auctionsBytes = auctions.bytes;
  auctions = { status: 304, lastModified: auctions.lastModified }; // drop the parsed body before the next one
  summarizer.addCommodities(checkCommodities(market, commodities.body));
  const commoditiesBytes = commodities.bytes;
  // A Last-Modified well ahead of our clock is not trusted: it would skip
  // the ratio check and, sent back as If-Modified-Since, stall later runs.
  const trusted = (endpoint: string, lm: Date | null): Date | null => {
    if (lm === null || lm.getTime() <= fetchedAt.getTime() + MAX_CLOCK_SKEW_MS) return lm;
    log("feed.bad_last_modified", { market: market.slug, endpoint, lastModified: lm.toISOString(), fetchedAt: fetchedAt.toISOString() });
    return null;
  };
  const auctionsModifiedAt = trusted("auctions", auctions.lastModified);
  const commoditiesModifiedAt = trusted("commodities", commodities.lastModified);
  commodities = { status: 304, lastModified: commoditiesModifiedAt };
  const summary = summarizer.finish();
  const rssAfterParse = mib();

  const override = checkPlausible(summary, previous, market, config, {
    auctionsAt: auctionsModifiedAt,
    commoditiesAt: commoditiesModifiedAt,
    fetchedAt,
  });
  if (override) {
    log("feed.ratio_override", {
      market: market.slug,
      house: market.houseId,
      endpoints: override.endpoints,
      auctions: summary.auctionCount,
      previousAuctions: previous!.auctionCount,
      commodities: summary.commodityCount,
      previousCommodities: previous!.commodityCount,
      previousAuctionsAt: previous!.auctionsModifiedAt?.toISOString() ?? null,
      previousCommoditiesAt: previous!.commoditiesModifiedAt?.toISOString() ?? null,
      auctionsAt: auctionsModifiedAt?.toISOString() ?? null,
      commoditiesAt: commoditiesModifiedAt?.toISOString() ?? null,
      hoursApart: override.hoursApart,
      note: `a drop below FEED_MIN_RATIO accepted: the last good data is at least ${config.ratioGraceHours} h older than this data`,
    });
  }
  if (summary.multiBonus > 0) {
    log("feed.multi_bonus", { market: market.slug, skipped: summary.multiBonus, note: "auctions with more than one bonus id are left out of the summary" });
  }

  const snapshotId = await writeSnapshot(db, {
    marketId,
    houseId: market.houseId,
    fetchedAt,
    auctionsModifiedAt,
    commoditiesModifiedAt,
    auctionCount: summary.auctionCount,
    commodityCount: summary.commodityCount,
    skippedCount: summary.multiBonus,
    rows: summary.rows,
    levels: summary.levels,
  });
  log("feed.snapshot", {
    market: market.slug,
    house: market.houseId,
    snapshot: snapshotId,
    dataAt: auctionsModifiedAt?.toISOString() ?? null,
    auctions: summary.auctionCount,
    commodities: summary.commodityCount,
    rows: summary.rows.length,
    levels: summary.levels.length,
    multiBonus: summary.multiBonus,
    invalid: summary.invalid,
    bidOnly: summary.bidOnly,
    bytes: auctionsBytes + commoditiesBytes,
    ms: Date.now() - started,
    rssMiB: rssAfterParse,
  });
  const outcome: MarketOutcome = { market: market.slug, status: "written", snapshotId };
  const searching = Date.now();
  try {
    const deals = await buildDeals(db, { snapshotId, levels: summary.levels, vendorSells: opts.vendorSells });
    log("feed.deals", { market: market.slug, snapshot: snapshotId, ...deals, ms: Date.now() - searching, rssMiB: mib() });
  } catch (error) {
    log("feed.deals_failed", { market: market.slug, snapshot: snapshotId, error: error instanceof Error ? error.message : String(error) });
    outcome.withoutDeals = true;
  }
  return outcome;
}

/**
 * Looks up item names and details within the run's budget: first the items the
 * caller wants, then what their recipes make and take, then what is listed.
 */
async function lookUpWithinBudget(opts: RunOptions, snapshotIds: readonly number[], startedAt: Date): Promise<void> {
  const { db, client, config, log, wantedItems = [] } = opts;
  const now = opts.now ?? (() => new Date());
  const passes = [
    (limit: number) => wantedNeedingLookup(db, wantedItems, limit),
    // Again: the recipes stored by the first pass now say what they make and take.
    (limit: number) => wantedNeedingLookup(db, wantedItems, limit),
    (limit: number) => listedNeedingLookup(db, snapshotIds, limit),
  ];
  const total = { asked: 0, found: 0 };
  // A failed lookup stores nothing, so a later pass would offer the item again. It waits for the next run.
  const failed = new Set<number>();
  let stoppedBy: string | null = null;
  for (const pass of passes) {
    const left = config.nameBudget - total.asked - failed.size;
    if (left <= 0) break;
    const ids = (await pass(left + failed.size)).filter((id) => !failed.has(id)).slice(0, left);
    // Items are the same in every market of a region, and their names are always asked for in English.
    const result = await lookUpItems(client, config.markets[0]!.region, ids, {
      pauseMs: config.namePauseMs,
      until: new Date(startedAt.getTime() + LOOKUP_WINDOW_MS),
      now,
      store: (items) => storeItems(db, items),
    });
    total.asked += result.asked;
    total.found += result.found;
    for (const id of result.failed) failed.add(id);
    if ((stoppedBy = result.stoppedBy)) break;
  }
  if (total.asked + failed.size > 0 || stoppedBy) log("feed.names", { ...total, failed: failed.size, ...(stoppedBy ? { stoppedBy } : {}) });
}

/**
 * Runs every configured market. Resolves ok=true only if every market
 * succeeded. One market's failure, at any step, does not stop the others, the
 * item lookups or the purge.
 */
export async function runFeed(opts: RunOptions): Promise<{ ok: boolean; outcomes: MarketOutcome[] }> {
  const { db, config, log } = opts;
  const startedAt = (opts.now ?? (() => new Date()))();
  const outcomes: MarketOutcome[] = [];
  let ok = true;
  const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));

  for (const market of config.markets) {
    let marketId: number;
    try {
      marketId = await ensureMarket(db, market);
      const outcome = await fetchAndWrite(opts, market, marketId);
      outcomes.push(outcome);
      if (outcome.withoutDeals) ok = false;
    } catch (error) {
      const kind = error instanceof FeedRejected ? "rejected" : error instanceof BlizzardError ? "blizzard" : "error";
      log("feed.failed", { market: market.slug, house: market.houseId, kind, error: describe(error), keptPrevious: true });
      outcomes.push({ market: market.slug, status: "failed", error: describe(error) });
      ok = false;
      continue;
    }
    try {
      const thinned = await thinSnapshots(db, marketId);
      if (thinned > 0) log("feed.thinned", { market: market.slug, snapshots: thinned });
    } catch (error) {
      log("feed.upkeep_failed", { market: market.slug, error: describe(error) });
      ok = false;
    }
  }

  try {
    await lookUpWithinBudget(opts, outcomes.flatMap((o) => o.snapshotId ?? []), startedAt);
  } catch (error) {
    log("feed.upkeep_failed", { error: describe(error) });
    ok = false;
  }

  try {
    const purged = await purgeExpiredApiData(db);
    if (purged.snapshots + purged.itemPrices + purged.itemNames + purged.priceLevels > 0) log("feed.purged", { ...purged });
  } catch (error) {
    log("feed.purge_failed", { error: describe(error) });
    ok = false;
  }
  return { ok, outcomes };
}
