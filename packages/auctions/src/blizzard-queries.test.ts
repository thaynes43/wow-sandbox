import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { startTestPostgres, type TestPostgres } from "@wow/db/testing";
import {
  BLIZZARD_LIMITS,
  getBlizzardItemHistory,
  getBlizzardItemPrices,
  getItemOverview,
} from "./blizzard-queries.js";
import { parseItem } from "./feed/items.js";
import { storeItems, writeSnapshot } from "./feed/store.js";
import { getLatestPriceLevels } from "./price-levels.js";
import { findMarket, getLatestScan, listMarkets, searchItems, variantLabel } from "./queries.js";
import { seedSampleData } from "./seed.js";

// Readers of Blizzard data next to the made-up seed scans. Blizzard rows here
// are made up too (ids 9007xx); only their shape matches the API.

let pg: TestPostgres;
let alliance: number;
let horde: number;
const DAY = 24 * 60 * 60 * 1000;
/** Too few auctions for the ranking prices. */
const unranked = { thirdUnitBuyout: null, middleUnitBuyout: null };
const dataAt = new Date(Date.now() - 20 * 60 * 1000);

beforeAll(async () => {
  pg = await startTestPostgres();
  await seedSampleData(pg.db);
  alliance = (await findMarket(pg.db, "us-normal-alliance"))!.id;
  horde = (await findMarket(pg.db, "us-normal-horde"))!.id;

  const base = {
    marketId: alliance,
    houseId: 4001,
    commoditiesModifiedAt: null,
    auctionCount: 10,
    commodityCount: 5,
    skippedCount: 0,
    levels: [],
  };
  // An older snapshot, two days ago, then the newest one.
  await writeSnapshot(pg.db, {
    ...base,
    fetchedAt: new Date(Date.now() - 2 * DAY),
    auctionsModifiedAt: new Date(Date.now() - 2 * DAY - 60_000),
    rows: [{ itemId: 900701, suffixId: 7001, auctions: 3, quantity: 3, minUnitBuyout: 5000, medianUnitBuyout: 5200, ...unranked }],
  });
  await writeSnapshot(pg.db, {
    ...base,
    fetchedAt: new Date(),
    auctionsModifiedAt: dataAt,
    rows: [
      { itemId: 2589, suffixId: 0, auctions: 40, quantity: 800, minUnitBuyout: 11, medianUnitBuyout: 13, ...unranked },
      { itemId: 900701, suffixId: 0, auctions: 2, quantity: 2, minUnitBuyout: 4100, medianUnitBuyout: 4100, ...unranked },
      { itemId: 900701, suffixId: 7001, auctions: 5, quantity: 5, minUnitBuyout: 4500, medianUnitBuyout: 4800, ...unranked },
      { itemId: 900702, suffixId: 0, auctions: 9, quantity: 90, minUnitBuyout: 300, medianUnitBuyout: 320, ...unranked },
      { itemId: 900777, suffixId: 0, auctions: 1, quantity: 1, minUnitBuyout: null, medianUnitBuyout: null, ...unranked },
    ],
    levels: [
      { itemId: 2589, suffixId: 0, unitPrice: 11, quantity: 500 },
      { itemId: 2589, suffixId: 0, unitPrice: 13, quantity: 300 },
    ],
  });
  await storeItems(pg.db, [
    parseItem(900701, { id: 900701, name: "Made-up Ridge Boots", quality: { type: "UNCOMMON" } }),
    parseItem(900702, { id: 900702, name: "Made-up Ore", quality: { type: "COMMON" } }),
    parseItem(900777, null),
  ]);
});

afterAll(async () => {
  await pg?.stop();
});

describe("markets", () => {
  it("carry the time of their newest Blizzard data", async () => {
    const markets = await listMarkets(pg.db);
    const a = markets.find((m) => m.id === alliance)!;
    expect(a.latestBlizzardAt?.getTime()).toBe(dataAt.getTime());
    expect(markets.find((m) => m.id === horde)!.latestBlizzardAt).toBeNull();
  });
});

describe("latest Blizzard prices", () => {
  it("gives an item's variants and their history, oldest first, from live rows only", async () => {
    const prices = await getBlizzardItemPrices(pg.db, { itemId: 900701, marketId: alliance });
    expect(prices!.variants.map((v) => [v.suffixId, v.minUnitBuyout])).toEqual([
      [0, 4100],
      [7001, 4500],
    ]);
    const history = await getBlizzardItemHistory(pg.db, { itemId: 900701, suffixId: 7001, marketId: alliance, days: 7 });
    expect(history.points.map((p) => p.minUnitBuyout)).toEqual([5000, 4500]);
    expect(history.range).toMatchObject({ lowest: { copper: 4500 }, highest: { copper: 5000 } });
    expect((await getBlizzardItemHistory(pg.db, { itemId: 900701, suffixId: 7001, marketId: alliance, days: 1 })).points).toHaveLength(1);
    expect((await getBlizzardItemHistory(pg.db, { itemId: 900701, suffixId: 7001, marketId: alliance, days: 999 })).days).toBe(
      BLIZZARD_LIMITS.historyDaysMax,
    );

    // An expired snapshot is not served even before the purge runs.
    await pg.db.execute(sql`
      UPDATE auctions.api_snapshots SET expires_at = now() WHERE fetched_at < now() - interval '1 day'`);
    const after = await getBlizzardItemHistory(pg.db, { itemId: 900701, suffixId: 7001, marketId: alliance, days: 7 });
    expect(after.points.map((p) => p.minUnitBuyout)).toEqual([4500]);
  });

  it("returns the full 708-hour window when requested, with honest bounded truncation", async () => {
    const marketId = Number((await pg.db.execute(sql`
      INSERT INTO auctions.markets (region, ruleset, faction) VALUES ('eu', 'normal', 'alliance') RETURNING id`)).rows[0]!.id);
    const newest = new Date(Date.now() - 5 * 60_000);
    await pg.db.execute(sql`
      WITH snapshots AS (
        INSERT INTO auctions.api_snapshots (market_id, fetched_at, expires_at, auctions_modified_at)
        SELECT ${marketId}, ${newest}::timestamptz - n * interval '1 hour',
               ${newest}::timestamptz - n * interval '1 hour' + interval '29 days 12 hours',
               ${newest}::timestamptz - n * interval '1 hour'
          FROM generate_series(0, 707) n
        RETURNING id, market_id, fetched_at, expires_at
      )
      INSERT INTO auctions.api_item_prices
        (snapshot_id, market_id, fetched_at, expires_at, item_id, suffix_id, auctions, quantity, min_unit_buyout, median_unit_buyout)
      SELECT id, market_id, fetched_at, expires_at, 900703, 0, 5, 5,
             1000 + extract(epoch FROM ${newest}::timestamptz - fetched_at)::int / 3600,
             1000 + extract(epoch FROM ${newest}::timestamptz - fetched_at)::int / 3600
        FROM snapshots`);
    const input = { itemId: 900703, suffixId: 0, marketId, days: 30 };
    const full = await getBlizzardItemHistory(pg.db, { ...input, limit: 720 });
    expect(full.points).toHaveLength(708);
    expect(full.truncated).toBe(false);
    expect(full.points[0]!.minUnitBuyout).toBe(1707);
    expect(full.points.at(-1)!.minUnitBuyout).toBe(1000);
    const capped = await getBlizzardItemHistory(pg.db, { ...input, limit: 7 });
    expect(capped.truncated).toBe(true);
    expect(capped.points.map((p) => p.minUnitBuyout)).toEqual([1006, 1005, 1004, 1003, 1002, 1001, 1000]);
    expect(capped.range).toMatchObject({ lowest: { copper: 1000 }, highest: { copper: 1006 } });
    const defaults = await getBlizzardItemHistory(pg.db, input);
    expect(defaults.points).toHaveLength(BLIZZARD_LIMITS.historyPointsDefault);
    expect(defaults.truncated).toBe(true);

    // Extra observations within the same window still cannot exceed the hard cap.
    await pg.db.execute(sql`
      WITH snapshots AS (
        INSERT INTO auctions.api_snapshots (market_id, fetched_at, expires_at)
        SELECT ${marketId}, ${newest}::timestamptz - (n + 0.5) * interval '1 hour',
               ${newest}::timestamptz - (n + 0.5) * interval '1 hour' + interval '29 days 12 hours'
          FROM generate_series(0, 24) n
        RETURNING id, market_id, fetched_at, expires_at
      )
      INSERT INTO auctions.api_item_prices
        (snapshot_id, market_id, fetched_at, expires_at, item_id, suffix_id, auctions, quantity, min_unit_buyout, median_unit_buyout)
      SELECT id, market_id, fetched_at, expires_at, 900703, 0, 5, 5, 1000, 1000 FROM snapshots`);
    const maximum = await getBlizzardItemHistory(pg.db, { ...input, limit: 10_000 });
    expect(maximum.points).toHaveLength(720);
    expect(maximum.truncated).toBe(true);
  });
});

describe("search and items", () => {
  it("finds items by Blizzard's names and by id, with Blizzard's lowest price beside the scan's", async () => {
    const linen = (await searchItems(pg.db, { query: "linen", marketId: alliance }))[0]!;
    expect(linen).toMatchObject({ id: 2589, name: "Linen Cloth", blizzardLowestUnitBuyout: 11 });
    expect(linen.lowestUnitBuyout).toBeGreaterThan(0);
    expect(linen.blizzardDataAt).toBeInstanceOf(Date);

    const ore = await searchItems(pg.db, { query: "made-up ore", marketId: alliance });
    expect(ore.map((h) => h.id)).toEqual([900702]);
    expect(ore[0]).toMatchObject({ blizzardLowestUnitBuyout: 300, lowestUnitBuyout: null, nameKnown: true });

    const unnamed = await searchItems(pg.db, { query: "900777", marketId: alliance });
    expect(unnamed[0]).toMatchObject({ id: 900777, name: "Item 900777", nameKnown: false });

    const elsewhere = await searchItems(pg.db, { query: "made-up ore", marketId: horde });
    expect(elsewhere[0]).toMatchObject({ blizzardLowestUnitBuyout: null, blizzardDataAt: null });
  });

  it("describes an item from any source, with bonus-id variants", async () => {
    const boots = await getItemOverview(pg.db, 900701, alliance);
    expect(boots).toMatchObject({ name: "Made-up Ridge Boots", nameKnown: true, quality: 2 });
    expect(boots!.variants.map((v) => variantLabel(v.suffixId, v.suffixName))).toEqual(["No bonus", "Bonus 7001"]);
    const cloak = await getItemOverview(pg.db, 990001, alliance);
    expect(cloak!.variants.map((v) => variantLabel(v.suffixId, v.suffixName))).toEqual(["of the Bear", "of the Eagle", "of the Monkey"]);
    expect((await getItemOverview(pg.db, 900777, alliance))!.name).toBe("Item 900777");
    expect(await getItemOverview(pg.db, 424242, alliance)).toBeNull();
  });

  it("keeps the scan table to uploads", async () => {
    const scan = await getLatestScan(pg.db, { marketId: alliance });
    expect(scan!.rows.some((r) => [900701, 900702, 900777].includes(r.itemId))).toBe(false);
  });
});

describe("price levels by source", () => {
  it("serves the market's newest source: Blizzard here, the made-up seed scan where there is no Blizzard data", async () => {
    const [linen] = await getLatestPriceLevels(pg.db, { marketId: alliance, itemIds: [2589] });
    expect(linen).toMatchObject({ source: "blizzard", levels: [{ unitPrice: 11, quantity: 500 }, { unitPrice: 13, quantity: 300 }] });

    const seeded = await getLatestPriceLevels(pg.db, { marketId: horde, itemIds: [2589, 990001, 13468] });
    expect(seeded.length).toBeGreaterThan(0);
    expect(seeded.every((s) => s.source === "seed")).toBe(true);
    const summary = await pg.db.execute(sql`
      SELECT s.item_id, s.suffix_id, s.quantity, s.min_unit_buyout FROM auctions.scan_item_summaries s
       WHERE s.market_id = ${horde} AND s.scanned_at = (SELECT max(scanned_at) FROM auctions.scans WHERE market_id = ${horde})`);
    for (const levels of seeded) {
      const row = summary.rows.find((r) => r.item_id === levels.itemId && r.suffix_id === levels.suffixId)!;
      expect(levels.levels[0]!.unitPrice).toBe(Number(row.min_unit_buyout));
      expect(levels.levels.reduce((sum, l) => sum + l.quantity, 0)).toBe(Number(row.quantity));
      const prices = levels.levels.map((l) => l.unitPrice);
      expect(new Set(prices).size).toBe(prices.length);
      expect([...prices].sort((a, b) => a - b)).toEqual(prices);
    }
  });
});
