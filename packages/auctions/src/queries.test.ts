import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { startTestPostgres, type TestPostgres } from "@wow/db/testing";
import { findMarket, getItem, getItemHistory, getItemPrices, getLatestScan, LIMITS, listMarkets, searchItems } from "./queries.js";
import { seedSampleData, SEED_ITEMS } from "./seed.js";

let pg: TestPostgres;
let alliance: number;

beforeAll(async () => {
  pg = await startTestPostgres();
  await seedSampleData(pg.db);
  alliance = (await findMarket(pg.db, "us-normal-alliance"))!.id;
});

afterAll(async () => {
  await pg?.stop();
});

describe("seed", () => {
  it("is repeatable and replaces only its own scans", async () => {
    const before = await pg.db.execute(sql`SELECT count(*)::int AS n FROM auctions.scan_item_summaries`);
    await pg.db.execute(sql`
      INSERT INTO auctions.scans (market_id, scanned_at, source) VALUES (${alliance}, now() - interval '50 days', 'upload')`);
    await seedSampleData(pg.db);
    const after = await pg.db.execute(sql`SELECT count(*)::int AS n FROM auctions.scan_item_summaries`);
    expect(after.rows[0]!.n).toBe(before.rows[0]!.n);
    const uploads = await pg.db.execute(sql`SELECT count(*)::int AS n FROM auctions.scans WHERE source = 'upload'`);
    expect(uploads.rows[0]!.n).toBe(1);
    await pg.db.execute(sql`DELETE FROM auctions.scans WHERE source = 'upload'`);
  });
});

describe("markets", () => {
  it("lists both seed markets with labels and their latest scan", async () => {
    const markets = await listMarkets(pg.db);
    expect(markets.map((m) => m.label)).toEqual(["US Normal Alliance", "US Normal Horde"]);
    expect(markets.every((m) => m.latestScanSource === "seed")).toBe(true);
    const ages = markets.map((m) => (Date.now() - m.latestScanAt!.getTime()) / 3_600_000);
    expect(ages[0]).toBeCloseTo(2, 0);
    expect(ages[1]).toBeCloseTo(30, 0);
    expect(await findMarket(pg.db, "nope; drop table")).toBeNull();
  });
});

describe("search", () => {
  it("finds items by name fragment, prefix first, with the latest lowest price", async () => {
    const hits = await searchItems(pg.db, { query: "cloth", marketId: alliance });
    expect(hits.map((h) => h.name)).toEqual(
      expect.arrayContaining(["Linen Cloth", "Wool Cloth", "Silk Cloth", "Mageweave Cloth"]),
    );
    expect(hits.every((h) => h.lowestUnitBuyout === null || h.lowestUnitBuyout > 0)).toBe(true);
    const lotus = await searchItems(pg.db, { query: "lotus", marketId: alliance });
    expect(lotus[0]?.name).toBe("Black Lotus");
  });

  it("finds an item by id", async () => {
    const hits = await searchItems(pg.db, { query: "13468", marketId: alliance });
    expect(hits[0]?.id).toBe(13468);
  });

  it("treats LIKE wildcards as text and ignores empty queries", async () => {
    expect(await searchItems(pg.db, { query: "%", marketId: alliance })).toEqual([]);
    expect(await searchItems(pg.db, { query: "_", marketId: alliance })).toEqual([]);
    expect(await searchItems(pg.db, { query: "   ", marketId: alliance })).toEqual([]);
  });

  it("caps results", async () => {
    const hits = await searchItems(pg.db, { query: "e", marketId: alliance, limit: 10_000 });
    expect(hits.length).toBeLessThanOrEqual(LIMITS.searchMax);
    expect((await searchItems(pg.db, { query: "e", marketId: alliance, limit: 3 })).length).toBe(3);
  });
});

describe("item prices and history", () => {
  it("returns the latest price for each variant of an item with suffixes", async () => {
    const item = await getItem(pg.db, 990001);
    expect(item?.variants.map((v) => v.suffixName)).toEqual(["of the Bear", "of the Eagle", "of the Monkey"]);
    const prices = await getItemPrices(pg.db, { itemId: 990001, marketId: alliance });
    expect(prices.length).toBeGreaterThan(0);
    for (const p of prices) {
      expect(p.source).toBe("seed");
      expect(Number.isInteger(p.minUnitBuyout)).toBe(true);
      expect(p.medianUnitBuyout!).toBeGreaterThanOrEqual(p.minUnitBuyout!);
    }
  });

  it("returns history oldest first, bounded, with the range of the returned points", async () => {
    const full = await getItemHistory(pg.db, { itemId: 2589, suffixId: 0, marketId: alliance, days: 45 });
    expect(full.points.length).toBeGreaterThan(20);
    const times = full.points.map((p) => p.scannedAt.getTime());
    expect([...times].sort((a, b) => a - b)).toEqual(times);
    const mins = full.points.map((p) => p.minUnitBuyout!).filter(Number.isFinite);
    expect(full.range.lowest?.copper).toBe(Math.min(...mins));
    expect(full.range.highest?.copper).toBe(Math.max(...mins));

    const capped = await getItemHistory(pg.db, { itemId: 2589, suffixId: 0, marketId: alliance, days: 45, limit: 5 });
    expect(capped.points).toHaveLength(5);
    expect(capped.truncated).toBe(true);
    expect(capped.points.at(-1)!.scannedAt).toEqual(full.points.at(-1)!.scannedAt);

    const clamped = await getItemHistory(pg.db, { itemId: 2589, suffixId: 0, marketId: alliance, days: 99_999, limit: 99_999 });
    expect(clamped.days).toBe(LIMITS.historyDaysMax);
  });

  it("returns nothing for unknown items", async () => {
    expect(await getItem(pg.db, 424242)).toBeNull();
    expect(await getItem(pg.db, -1)).toBeNull();
    expect(await getItemPrices(pg.db, { itemId: 424242, marketId: alliance })).toEqual([]);
  });

  it("lists the latest scan by item name", async () => {
    const scan = await getLatestScan(pg.db, { marketId: alliance });
    expect(scan?.source).toBe("seed");
    expect(scan!.rows.length).toBeGreaterThan(SEED_ITEMS.length / 2);
    const names = scan!.rows.map((r) => r.name);
    expect([...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))).toEqual(names);
  });
});
