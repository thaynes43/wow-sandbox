import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { startTestPostgres, type TestPostgres } from "@wow/db/testing";
import { getBlizzardItemPrices } from "../blizzard-queries.js";
import { ensureMarket, KEEP_ALL_MS, storeItems, thinSnapshots, writeSnapshot } from "../feed/store.js";
import { Summarizer } from "../feed/summarize.js";
import { writeMadeUpDetails, writeMadeUpMarket, type MadeUpItem } from "../testing/market.js";
import { listAuctionCategories, subcategoryName } from "./categories.js";
import { getNewestComparison } from "./comparison.js";
import { browseAuctions, BROWSE_LIMITS, type BrowseFilters, type BrowseSort } from "./query.js";

// The auction browser (ADR-006) on made-up data: first a handful of listings
// whose right answers are plain to see, then a house of real size.

const HOUR = 60 * 60 * 1000;
const NORMAL = { slug: "us-normal-alliance", region: "us", ruleset: "normal", rulesetId: 2, faction: "alliance", houseId: 4001 } as const;
const BY_CHANGE: BrowseSort = { by: "change", descending: false };
const BY_NAME: BrowseSort = { by: "name", descending: false };

let pg: TestPostgres;
let marketId: number;

type Listing = [item: number, prices: number[], bonus?: number];

/** One snapshot of single-unit auctions, written by the feed's own code. */
async function snapshot(at: Date, listings: Listing[], options: { houseId?: number; commodities?: [item: number, stacks: [units: number, price: number][]][] } = {}): Promise<number> {
  const s = new Summarizer();
  s.addAuctions(listings.flatMap(([id, prices, bonus]) => prices.map((buyout) => ({ item: { id, ...(bonus ? { bonus_lists: [bonus] } : {}) }, buyout, quantity: 1 }))));
  s.addCommodities((options.commodities ?? []).flatMap(([id, stacks]) => stacks.map(([quantity, unit_price]) => ({ item: { id }, quantity, unit_price }))));
  const summary = s.finish();
  return writeSnapshot(pg.db, {
    marketId,
    houseId: options.houseId ?? 4001,
    fetchedAt: at,
    auctionsModifiedAt: at,
    commoditiesModifiedAt: at,
    auctionCount: summary.auctionCount,
    commodityCount: summary.commodityCount,
    skippedCount: 0,
    rows: summary.rows,
    levels: summary.levels,
  });
}

async function browse(sort: BrowseSort = BY_NAME, filters: BrowseFilters = {}) {
  return (await browseAuctions(pg.db, { marketId, sort, filters }))!;
}

beforeAll(async () => {
  pg = await startTestPostgres();
  marketId = await ensureMarket(pg.db, NORMAL);
});

afterAll(async () => {
  await pg?.stop();
});

describe("ranking and comparison", () => {
  const now = new Date(Date.now() - 10 * 60 * 1000);
  const ago = (hours: number) => new Date(now.getTime() - hours * HOUR);
  const steady = [100, 100, 100, 110, 120];

  beforeEach(async () => {
    await pg.db.execute(sql`DELETE FROM auctions.api_snapshots`);
  });

  it("keeps one absurd listing, cheap or dear, now or then, from moving an item", async () => {
    await snapshot(ago(24), [
      [900001, [...steady, 1]], // yesterday's silly bargain
      [900002, steady],
      [900003, steady],
      [900004, [1000, 1000, 1000, 1000, 1000]], // really dropped
      [900005, [100, 100]], // too few to tell
    ]);
    await snapshot(now, [
      [900001, steady],
      [900002, [...steady, 1]], // today's
      [900003, [...steady, 9_999_999]],
      [900004, [800, 800, 800, 900, 1000]],
      [900005, [1, 1]],
    ]);
    const { rows } = await browse(BY_CHANGE);
    expect(rows.map((r) => [r.itemId, r.change])).toEqual([
      [900004, -20],
      [900002, 0],
      [900003, 0],
      [900001, 0],
      [900005, null],
    ]);
    // The absurd price still shows as what it is: the lowest asking price.
    expect(rows.find((r) => r.itemId === 900002)!.minUnitBuyout).toBe(1);
  });

  it("measures the gap by auctions, so one huge dear stack cannot make a bargain", async () => {
    await snapshot(now, [[900010, [50, 50, 50, 100, 200, 200, 200]]], {
      commodities: [[900011, [[5, 10], [5, 10], [5, 10], [5, 11], [5, 11], [5000, 900]]]],
    });
    const { rows } = await browse({ by: "gap", descending: true });
    expect(rows.map((r) => [r.itemId, r.gap, r.medianUnitBuyout])).toEqual([
      [900010, 50, 100],
      [900011, 0, 900],
    ]);
  });

  it("sorts items with too few auctions after the rest in a price order, whichever way", async () => {
    await snapshot(now, [
      [900020, steady],
      [900021, [9_999_999]],
      [900022, [500, 500, 500, 500, 500]],
      [900023, [2]],
    ]);
    expect((await browse({ by: "price", descending: true })).rows.map((r) => [r.itemId, r.thin])).toEqual([
      [900022, false],
      [900020, false],
      [900021, true],
      [900023, true],
    ]);
    expect((await browse({ by: "median", descending: false })).rows.map((r) => r.itemId)).toEqual([900020, 900022, 900023, 900021]);
  });

  it("shows an item with variants once, and compares its most listed variant with itself", async () => {
    const dear = [5000, 5000, 5000, 5000, 5000, 5000];
    await snapshot(ago(24), [
      [900030, [100, 100, 100, 100, 100], 7001],
      [900030, dear, 7002],
    ]);
    await snapshot(now, [
      [900030, [40, 90], 7001], // its cheap variant nearly sold out
      [900030, [4000, 4000, 4000, 5000, 5000, 5000], 7002],
      [900030, [7000], 7003],
    ]);
    const { rows, total } = await browse(BY_CHANGE);
    expect(total).toBe(1);
    expect(rows[0]).toMatchObject({ variants: 3, auctions: 9, quantity: 9, minUnitBuyout: 40, medianUnitBuyout: 4000, leadSuffixId: 7002, change: -20 });
    // The item's own page says the same about that variant.
    const item = await getBlizzardItemPrices(pg.db, { itemId: 900030, marketId });
    expect(item!.variants.map((v) => [v.suffixId, v.change])).toEqual([
      [7001, null],
      [7002, -20],
      [7003, null],
    ]);
    expect(item!.comparison).toMatchObject({ hours: 24 });
  });

  it("compares with the snapshot nearest to 24 hours earlier and gives the real span", async () => {
    await snapshot(ago(33), [[900040, [300, 300, 300, 300, 300]]]);
    await snapshot(ago(21), [[900040, [200, 200, 200, 200, 200]]]);
    await snapshot(ago(1), [[900040, [90, 90, 90, 90, 90]]]);
    await snapshot(now, [[900040, [100, 100, 100, 100, 100]]]);
    const result = await browse();
    expect(result.comparison).toEqual({ dataAt: ago(21), hours: 21 });
    expect(result.rows[0]!.change).toBe(-50);
  });

  it("compares with nothing when there is only much newer or much older data, or another house's", async () => {
    await snapshot(ago(40), [[900041, steady]]);
    await snapshot(ago(24), [[900041, steady]], { houseId: 4999 });
    await snapshot(ago(11), [[900041, steady]]);
    await snapshot(now, [[900041, [1, 1, 1, 1, 1]]]);
    const result = await browse(BY_CHANGE);
    expect(result.comparison).toBeNull();
    expect(result.rows[0]!.change).toBeNull();
    expect(await getNewestComparison(pg.db, marketId)).toBeNull();
    expect((await browse(BY_NAME, { changeMin: 1 })).total).toBe(0);
  });

  it("ignores snapshots from before ranking prices were kept", async () => {
    await snapshot(ago(24), [[900042, steady]]);
    await pg.db.execute(sql`UPDATE auctions.api_item_prices SET third_unit_buyout = NULL, middle_unit_buyout = NULL`);
    await snapshot(ago(14), [[900042, steady]]);
    await snapshot(now, [[900042, steady]]);
    expect((await browse()).comparison).toMatchObject({ hours: 14 });
  });

  it("always has a snapshot about a day old to compare with, through hourly runs and thinning", async () => {
    // Four days of hourly runs, each followed by the feed's thinning as the feed does it.
    const spans: number[] = [];
    for (let h = 96; h >= 0; h--) {
      const at = ago(h);
      const id = await snapshot(at, [[900050, [100 + h, 100 + h, 100 + h, 100 + h, 100 + h]]]);
      await thinSnapshots(pg.db, marketId, new Date(at.getTime() + 60_000));
      const kept = await pg.db.execute(sql`
        SELECT extract(epoch FROM s.fetched_at - c.fetched_at) / 3600 AS hours FROM auctions.api_snapshots s
          JOIN auctions.api_snapshots c ON c.id = s.compared_snapshot_id WHERE s.id = ${id}`);
      if (h <= 72) spans.push(Number(kept.rows[0]?.hours ?? NaN));
    }
    expect(spans.every((hours) => Math.abs(hours - 24) < 0.01)).toBe(true);
    // Only the last day in full, the compared one and one for each older UTC day stay.
    const left = await pg.db.execute(sql`SELECT fetched_at FROM auctions.api_snapshots`);
    const recent = left.rows.filter((r) => new Date(r.fetched_at as string).getTime() >= now.getTime() - KEEP_ALL_MS);
    expect(recent.length).toBeLessThanOrEqual(26);
    expect(left.rows.length).toBeLessThanOrEqual(26 + 5);
  }, 60_000);

  it("replaces the item list with the snapshot, and lets it expire with it", async () => {
    await snapshot(ago(1), [[900060, steady], [900061, steady]]);
    await snapshot(now, [[900061, steady]]);
    const totals = await pg.db.execute(sql`SELECT item_id FROM auctions.api_item_totals`);
    expect(totals.rows).toEqual([{ item_id: 900061 }]);
    const windows = await pg.db.execute(sql`
      SELECT bool_and(t.expires_at = s.expires_at AND t.expires_at <= t.fetched_at + interval '30 days') AS ok
        FROM auctions.api_item_totals t JOIN auctions.api_snapshots s ON s.id = t.snapshot_id`);
    expect(windows.rows[0]!.ok).toBe(true);
    await pg.db.execute(sql`UPDATE auctions.api_snapshots SET expires_at = now()`);
    expect(await browseAuctions(pg.db, { marketId, sort: BY_NAME })).toBeNull();
    expect((await listAuctionCategories(pg.db, marketId)).categories).toEqual([]);
    await pg.db.execute(sql`SELECT * FROM auctions.purge_expired_api_data()`);
    expect((await pg.db.execute(sql`SELECT 1 FROM auctions.api_item_totals`)).rows).toEqual([]);
  });
});

describe("a house of real size", () => {
  let items: MadeUpItem[];
  let byId: Map<number, MadeUpItem>;

  beforeAll(async () => {
    await pg.db.execute(sql`DELETE FROM auctions.api_snapshots`);
    ({ items } = await writeMadeUpMarket(pg.db));
    byId = new Map(items.map((i) => [i.id, i]));
  }, 120_000);

  it("reaches every listed item once by paging", async () => {
    const seen = new Set<number>();
    const first = (await browseAuctions(pg.db, { marketId, sort: BY_CHANGE, pageSize: BROWSE_LIMITS.pageSizeMax }))!;
    expect(first.total).toBeGreaterThan(7_000);
    for (let page = 1; page <= first.pages; page++) {
      const { rows } = (await browseAuctions(pg.db, { marketId, sort: BY_CHANGE, page, pageSize: BROWSE_LIMITS.pageSizeMax }))!;
      rows.forEach((r) => seen.add(r.itemId));
    }
    expect(seen.size).toBe(first.total);
    // Asking past the end gives the last page, and asking for more than the cap gives the cap.
    const past = (await browseAuctions(pg.db, { marketId, sort: BY_CHANGE, page: 999, pageSize: 9999 }))!;
    expect(past).toMatchObject({ page: first.pages, pages: first.pages });
    expect(past.rows.length).toBeGreaterThan(0);
  }, 60_000);

  it("works without item details: no categories, and every item in one list", async () => {
    expect((await listAuctionCategories(pg.db, marketId)).categories).toEqual([]);
    const { rows } = await browse({ by: "listed", descending: true });
    expect(rows).toHaveLength(BROWSE_LIMITS.pageSizeDefault);
    expect(rows.every((r) => r.category === null && r.requiredLevel === null)).toBe(true);
    expect((await browse(BY_NAME, { category: "none" })).total).toBe((await browse()).total);
  });

  describe("with item details", () => {
    beforeAll(async () => writeMadeUpDetails(pg.db, items));

    it("lists the categories in the game's order, with the items nobody can place", async () => {
      const { categories, uncategorized } = await listAuctionCategories(pg.db, marketId);
      expect(categories.map((c) => c.name)).toEqual(["Weapon", "Armor", "Container", "Consumable", "Trade Goods", "Recipe", "Miscellaneous"]);
      expect(categories.reduce((sum, c) => sum + c.items, uncategorized)).toBe((await browse()).total);
      expect(categories[0]!.subcategories.map((s) => s.name)).toContain("Two-Handed Sword");
      expect(uncategorized).toBeGreaterThan(1_500);
      for (const c of categories) {
        expect((await browse(BY_NAME, { category: { classId: c.classId, subclassId: null } })).total, c.name).toBe(c.items);
      }
      expect((await browse(BY_NAME, { category: "none" })).total).toBe(uncategorized);
    });

    it("applies every filter together, search included", async () => {
      const filters: BrowseFilters = {
        query: "wood",
        category: { classId: 4, subclassId: 2 },
        qualities: [1, 2],
        levelMin: 10,
        levelMax: 50,
        priceMin: 50,
        priceMax: 200_000,
        quantityMin: 2,
        changeMin: 1,
      };
      const { rows, total, unknown } = await browse(BY_CHANGE, filters);
      expect(total).toBeGreaterThan(0);
      for (const row of rows) {
        const item = byId.get(row.itemId)!;
        expect(row.name).toMatch(/wood/i);
        expect([item.classId, item.subclassId]).toEqual([4, 2]);
        expect([1, 2]).toContain(row.quality);
        expect(row.requiredLevel).toBeGreaterThanOrEqual(10);
        expect(row.requiredLevel).toBeLessThanOrEqual(50);
        expect(row.minUnitBuyout).toBeGreaterThanOrEqual(50);
        expect(row.minUnitBuyout).toBeLessThanOrEqual(200_000);
        expect(row.quantity).toBeGreaterThanOrEqual(2);
        expect(Math.abs(row.change!)).toBeGreaterThanOrEqual(1);
      }
      // A name match has a name, so it has details here too: nothing is unknown.
      expect(unknown).toBe(0);
      const byLevel = await browse(BY_NAME, { levelMin: 20, levelMax: 30, priceMax: 50_000 });
      const nameless = await browse(BY_NAME, { category: "none", priceMax: 50_000 });
      expect(byLevel.unknown).toBe(nameless.total);
    });

    it("counts an item as left out only when nothing known rules it out", async () => {
      // We know this one's quality, but not its category.
      const item = items.find((i) => i.name === null && !i.bonuses.length)!;
      const armor = { classId: 4, subclassId: null };
      const without = (await browse(BY_NAME, { category: armor, qualities: [3] })).unknown;
      await pg.db.execute(sql`INSERT INTO auctions.items (id, name, quality) VALUES (${item.id}, 'Our Own Ring', 2)`);
      expect((await browse(BY_NAME, { category: armor, qualities: [3] })).unknown).toBe(without - 1);
      expect((await browse(BY_NAME, { category: armor, qualities: [2] })).unknown).toBe(without);
      expect((await browse(BY_NAME, { category: "none", qualities: [2] })).rows.map((r) => r.name)).toEqual(["Our Own Ring"]);
      await pg.db.execute(sql`DELETE FROM auctions.items`);
    });

    it("orders by each key, with unknown values last", async () => {
      const value = { price: "minUnitBuyout", median: "medianUnitBuyout", listed: "quantity", change: "change", gap: "gap" } as const;
      for (const [by, field] of Object.entries(value) as [keyof typeof value, (typeof value)[keyof typeof value]][]) {
        for (const descending of [false, true]) {
          const { rows } = await browse({ by, descending });
          const values = rows.map((r) => r[field]);
          expect(values.every((v) => v !== null), by).toBe(true);
          expect([...values].sort((a, b) => (descending ? b! - a! : a! - b!)), `${by} ${descending}`).toEqual(values);
        }
      }
      const names = (await browse()).rows.map((r) => r.name.toLowerCase());
      expect([...names].sort()).toEqual(names);
      const lastPage = (await browseAuctions(pg.db, { marketId, sort: BY_NAME, page: 999 }))!;
      expect(lastPage.rows.every((r) => !r.nameKnown)).toBe(true);
    });
  });

  it("treats a search as text, and finds a nameless item by its id", async () => {
    expect((await browse(BY_NAME, { query: "100%_" })).total).toBe(0);
    const nameless = items.find((i) => i.name === null && !i.bonuses.length)!;
    expect((await browse(BY_NAME, { query: String(nameless.id) })).rows.map((r) => r.name)).toEqual([`Item ${nameless.id}`]);
  });

  it("prefers our own name for an item over Blizzard's", async () => {
    await storeItems(pg.db, [{ itemId: 2589, found: true, name: "Blizzard's Cloth", quality: 1, category: null, details: null }]);
    await pg.db.execute(sql`INSERT INTO auctions.items (id, name, quality) VALUES (2589, 'Our Cloth', 1)`);
    expect((await browse(BY_NAME, { query: "2589" })).rows[0]!.name).toBe("Our Cloth");
    await pg.db.execute(sql`DELETE FROM auctions.items`);
  });
});

describe("weapon subcategories", () => {
  it("tells one-handed from two-handed, which Blizzard names the same", () => {
    expect([0, 1, 15].map((id) => subcategoryName(2, id, id === 15 ? "Dagger" : "Axe"))).toEqual(["One-Handed Axe", "Two-Handed Axe", "Dagger"]);
    expect(subcategoryName(2, 1, "Two-Handed Axes")).toBe("Two-Handed Axes");
    expect(subcategoryName(4, 1, "Cloth")).toBe("Cloth");
  });
});
