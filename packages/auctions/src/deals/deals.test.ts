import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { startTestPostgres, type TestPostgres } from "@wow/db/testing";
import { browseAuctions } from "../browse/query.js";
import { parseItem } from "../feed/items.js";
import { ensureMarket, storeItems } from "../feed/store.js";
import { purgeExpiredApiData } from "../queries.js";
import { itemRecord } from "../testing/item-record.js";
import { writeListings, type Listing } from "../testing/listings.js";
import { countPriceDays, getUsualPrices } from "../usual-prices.js";
import { buildDeals } from "./build.js";
import { getItemDeals, listDeals, type DealFilters, type DealSort } from "./query.js";

// Usual prices, the stored deals and their list, on a made-up market written
// by the feed's own code. The rule itself is tested in rule.test.ts.

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NORMAL = { slug: "us-normal-alliance", region: "us", ruleset: "normal", rulesetId: 2, faction: "alliance", houseId: 4001 } as const;
const BLADE = 900_001;
const CLOTH = 900_002;
const RING = 900_003;
const BY_GAIN: DealSort = { by: "gain", descending: true };

let pg: TestPostgres;
let marketId: number;
const now = new Date(Date.now() - 10 * 60 * 1000);
const ago = (hours: number) => new Date(now.getTime() - hours * HOUR);
/** Six auctions around a price: the cheapest asks exactly that. */
const around = (price: number) => [0, 1, 2, 3, 4, 5].map((n) => price + n * Math.ceil(price / 100));

const snapshot = async (at: Date, listings: Listing[], deals = false) => (await writeListings(pg.db, { at, listings, deals })).snapshotId;

/** One snapshot a day, as the feed's thinning leaves them: `prices[0]` was yesterday's. */
async function days(prices: number[], item = BLADE): Promise<void> {
  for (const [i, price] of prices.entries()) await snapshot(ago((i + 1) * 24 + 1), [[item, around(price)]]);
}

const usual = async (itemId = BLADE, suffixId = 0) => {
  const found = (await getUsualPrices(pg.db, { marketId, itemIds: [itemId] })).find((u) => u.suffixId === suffixId);
  return found && { unitPrice: found.unitPrice, days: found.days, latest: found.latest };
};
const deals = async (filters: DealFilters = {}, sort = BY_GAIN) => (await listDeals(pg.db, { marketId, sort, filters }))!;

beforeAll(async () => {
  pg = await startTestPostgres();
  marketId = await ensureMarket(pg.db, NORMAL);
});
afterAll(async () => {
  await pg?.stop();
});
beforeEach(async () => {
  await pg.db.execute(sql`TRUNCATE auctions.api_snapshots, auctions.api_item_names, auctions.scans CASCADE`);
});

describe("the usual price", () => {
  it("is the middle of the days, whatever one day asked, and never counts the snapshot it judges", async () => {
    await days([100, 101, 1, 102, 99, 9_999_999, 103]);
    await snapshot(now, [[BLADE, around(40)]]);
    expect(await usual()).toEqual({ unitPrice: 101, days: 7, latest: 100 });
  });

  it("gives today's many snapshots one vote", async () => {
    await days([100, 100, 100]);
    for (let h = 1; h <= 5; h++) await snapshot(ago(h), [[BLADE, around(h === 3 ? 7 : 50)]]);
    await snapshot(now, [[BLADE, around(50)]]);
    expect(await usual()).toEqual({ unitPrice: 100, days: 4, latest: 50 });
  });

  it("counts a day only with five auctions behind it", async () => {
    await days([100, 100]);
    await snapshot(ago(80), [[BLADE, [900, 901, 902, 903]]]);
    await snapshot(now, [[BLADE, around(100)]]);
    expect(await usual()).toMatchObject({ unitPrice: 100, days: 2 });
    expect(await usual(CLOTH)).toBeUndefined();
  });

  it("keeps variants apart", async () => {
    await snapshot(ago(30), [
      [RING, around(1_000), 7001],
      [RING, around(50), 7002],
    ]);
    await snapshot(now, [[RING, around(40), 7001]]);
    expect((await usual(RING, 7001))?.unitPrice).toBe(1_000);
    expect((await usual(RING, 7002))?.unitPrice).toBe(50);
    expect(await usual(RING, 0)).toBeUndefined();
  });

  it("looks back two weeks, and fills days from complete uploaded scans only", async () => {
    await snapshot(now, [[BLADE, around(100)]]);
    const scan = async (hours: number, price: number, over: { complete?: boolean; source?: string; auctions?: number } = {}) => {
      await pg.db.execute(sql`INSERT INTO auctions.item_variants (item_id, suffix_id) VALUES (${BLADE}, 0) ON CONFLICT DO NOTHING`);
      await pg.db.execute(sql`
        WITH s AS (
          INSERT INTO auctions.scans (market_id, scanned_at, source, complete)
          VALUES (${marketId}, ${ago(hours)}, ${over.source ?? "upload"}, ${over.complete ?? true}) RETURNING id, market_id, scanned_at)
        INSERT INTO auctions.scan_item_summaries (scan_id, market_id, scanned_at, item_id, suffix_id, auctions, quantity, min_unit_buyout, median_unit_buyout)
        SELECT id, market_id, scanned_at, ${BLADE}, 0, ${over.auctions ?? 9}, 9, ${price}, ${price} FROM s`);
    };
    await scan(5 * 24, 500);
    await scan(9 * 24, 700);
    await scan(12 * 24, 600);
    await scan(14 * 24 + 1, 1);
    await snapshot(ago(15 * 24), [[BLADE, around(2)]]);
    await scan(6 * 24, 2, { complete: false });
    await scan(7 * 24, 3, { source: "seed" });
    await scan(8 * 24, 4, { auctions: 2 });
    expect(await usual()).toEqual({ unitPrice: 600, days: 3, latest: 500 });
    // A day with both sources is still one day.
    await snapshot(ago(5 * 24 + 1), [[BLADE, around(520)]]);
    expect(await usual()).toMatchObject({ days: 3, latest: 500 });
    expect(await countPriceDays(pg.db, marketId)).toBe(4); // these, and the one with too few auctions
    // An upload newer than the snapshot is what gets judged, not history.
    await scan(-0.1, 9_999);
    expect(await usual()).toMatchObject({ days: 4, latest: 100 });
  });
});

describe("the deals of a snapshot", () => {
  const week = [100_000, 101_000, 99_000, 100_000, 100_000, 102_000, 100_000];

  it("flags a bargain against a week of prices, and says so when there are fewer", async () => {
    await days(week);
    const listing: Listing = [BLADE, [40_000]];
    await snapshot(now, [listing], true);
    expect(await getItemDeals(pg.db, { marketId, itemId: BLADE })).toEqual([
      { suffixId: 0, kind: "usual", from: 40_000, upTo: 40_000, units: 1, auctions: 1, cost: 40_000, worth: 100_000, gain: 55_000, off: 60, usual: 100_000, days: 7, vendorPays: null },
    ]);

    await pg.db.execute(sql`DELETE FROM auctions.api_snapshots WHERE fetched_at < ${ago(6 * 24)} OR fetched_at = ${now}`);
    await snapshot(now, [listing], true);
    expect(await usual()).toMatchObject({ days: 5 });
    expect((await deals()).rows).toEqual([]);
  });

  it("does not call a falling market a bargain", async () => {
    await days([52_000, 60_000, 68_000, 77_000, 88_000, 100_000, 115_000, 130_000]);
    await snapshot(now, [[BLADE, [45_000, 45_500, 46_000, 47_000, 48_000]]], true);
    expect((await deals()).rows).toEqual([]);
  });

  it("needs no history for a listing below what a vendor pays, whatever the variant", async () => {
    await storeItems(pg.db, [parseItem(RING, itemRecord({ id: RING, name: "Made-up Ring", sell: 4_000 }))]);
    await snapshot(now, [[RING, [1_000, 3_999, 9_000], 7001]], true);
    expect((await deals()).rows).toMatchObject([
      { itemId: RING, name: "Made-up Ring", suffixId: 7001, kind: "vendor", units: 1, cost: 1_000, worth: 4_000, gain: 3_000, vendorPays: 4_000, days: 0, usual: null },
    ]);
  });

  it("replaces the market's deals, refuses a snapshot that is not the newest, and goes with its snapshot", async () => {
    const other = [100_000, 101_000, 102_000, 103_000, 104_000];
    await snapshot(ago(1), [[BLADE, [20_000, ...other]]], true);
    expect((await deals()).rows.map((r) => [r.itemId, r.kind])).toEqual([[BLADE, "rest"]]);
    const id = await snapshot(now, [[CLOTH, [20_000, ...other]]], true);
    expect((await deals()).rows.map((r) => r.itemId)).toEqual([CLOTH]);
    const levels = [{ itemId: BLADE, suffixId: 0, unitPrice: 1, quantity: 1, auctions: 1 }];
    const older = await pg.db.execute(sql`SELECT id FROM auctions.api_snapshots WHERE fetched_at = ${ago(1)}`);
    expect(await buildDeals(pg.db, { snapshotId: Number(older.rows[0]!.id), levels })).toBeNull();
    expect(await buildDeals(pg.db, { snapshotId: 999_999, levels })).toBeNull();
    expect((await deals()).rows.map((r) => r.itemId)).toEqual([CLOTH]);
    await pg.db.execute(sql`DELETE FROM auctions.api_snapshots WHERE id = ${id}`);
    expect((await pg.db.execute(sql`SELECT count(*)::int AS n FROM auctions.api_deals`)).rows).toEqual([{ n: 0 }]);
  });

  it("expires with the oldest Blizzard price it rests on, and is then neither served nor kept", async () => {
    await days(week);
    await snapshot(ago(13.5 * 24), [[BLADE, around(100_000)]]);
    await snapshot(now, [[BLADE, [40_000]]], true);
    const row = (await pg.db.execute(sql`
      SELECT d.expires_at AS deal, (SELECT min(expires_at) FROM auctions.api_snapshots) AS oldest, s.expires_at AS own
        FROM auctions.api_deals d JOIN auctions.api_snapshots s ON s.id = d.snapshot_id`)).rows[0]!;
    expect(row.deal).toEqual(row.oldest);
    expect(new Date(row.own as string).getTime() - new Date(row.deal as string).getTime()).toBeGreaterThan(13 * DAY);

    await pg.db.execute(sql`UPDATE auctions.api_deals SET expires_at = fetched_at + interval '1 second'`);
    expect((await deals()).total).toBe(0);
    expect(await getItemDeals(pg.db, { marketId, itemId: BLADE })).toEqual([]);
    await purgeExpiredApiData(pg.db);
    expect((await pg.db.execute(sql`SELECT count(*)::int AS n FROM auctions.api_deals`)).rows).toEqual([{ n: 0 }]);
  });
});

describe("the list of deals", () => {
  const above = (price: number) => [price, price + 100, price + 200, price + 300, price + 400];

  beforeEach(async () => {
    await storeItems(pg.db, [
      parseItem(BLADE, itemRecord({ id: BLADE, name: "Made-up Blade", quality: "RARE", class: [2, "Weapon"], subclass: [7, "Sword"], requiredLevel: 30 })),
      parseItem(CLOTH, itemRecord({ id: CLOTH, name: "Made-up Cloth", quality: "COMMON", class: [7, "Trade Goods"], subclass: [5, "Cloth"], sell: 900 })),
    ]);
    await snapshot(
      now,
      [
        [BLADE, [40_000, ...above(100_000)]],
        [CLOTH, [100, 100]],
        [RING, [10_000, ...above(90_000)], 7001],
        [RING, [30_000, ...above(80_000)], 7002],
        [RING, above(500_000), 7003],
      ],
      true,
    );
  });

  it("has a row per variant and sorts by gain, share, price, cost and name", async () => {
    const order = async (by: DealSort["by"], descending: boolean) => (await deals({}, { by, descending })).rows.map((r) => `${r.itemId}.${r.suffixId}`);
    const [blade, cloth, first, second] = [`${BLADE}.0`, `${CLOTH}.0`, `${RING}.7001`, `${RING}.7002`];
    expect(await order("gain", true)).toEqual([first, blade, second, cloth]);
    expect(await order("off", true)).toEqual([first, cloth, second, blade]);
    expect(await order("price", false)).toEqual([cloth, first, second, blade]);
    expect(await order("cost", true)).toEqual([blade, second, first, cloth]);
    expect(await order("name", false)).toEqual([blade, cloth, first, second]);
  });

  it("shares the browser's filters and adds kind, gain and cost", async () => {
    const found = async (filters: DealFilters) => {
      const { rows, total, unknown } = await deals(filters);
      expect(total).toBe(rows.length);
      return [rows.map((r) => r.itemId), unknown];
    };
    expect(await found({ query: "blade" })).toEqual([[BLADE], 0]);
    expect(await found({ category: { classId: 7, subclassId: null } })).toEqual([[CLOTH], 2]);
    expect(await found({ category: "none" })).toEqual([[RING, RING], 0]);
    expect(await found({ qualities: [3], levelMin: 20 })).toEqual([[BLADE], 2]);
    expect(await found({ priceMax: 10_000 })).toEqual([[RING, CLOTH], 0]);
    expect(await found({ kind: "vendor" })).toEqual([[CLOTH], 0]);
    expect(await found({ gainMin: 50_000 })).toEqual([[RING, BLADE], 0]);
    expect(await found({ costMax: 10_000 })).toEqual([[RING, CLOTH], 0]);
  });

  it("holds a price per unit against every unit of a deal, and never cuts a lot to fit", async () => {
    const blade = async (priceMax: number) => (await deals({ query: "blade", priceMax })).total;
    expect([await blade(39_999), await blade(40_000)]).toEqual([0, 1]);

    // A vendor pays 900, so two auctions at two prices are one deal that costs 300.
    await snapshot(new Date(now.getTime() + 60_000), [[CLOTH, [100, 200]]], true);
    const cloth = async (filters: DealFilters) => (await deals({ query: "cloth", ...filters })).rows.map((r) => [r.from, r.upTo, r.units, r.cost, r.gain]);
    const lot = [[100, 200, 2, 300, 1_500]];
    expect(await cloth({})).toEqual(lot);
    for (const priceMax of [99, 100, 150, 199]) expect(await cloth({ priceMax }), `at most ${priceMax}`).toEqual([]);
    expect(await cloth({ priceMax: 200 })).toEqual(lot);
    expect(await cloth({ priceMin: 100, priceMax: 200 })).toEqual(lot);
    expect(await cloth({ priceMin: 101 })).toEqual([]);
    expect(await cloth({ costMax: 299 })).toEqual([]);
    expect(await cloth({ costMax: 300 })).toEqual(lot);
  });

  it("marks the item in the auction browser with its best deal", async () => {
    const { rows } = (await browseAuctions(pg.db, { marketId, sort: { by: "name", descending: false } }))!;
    expect(rows.map((r) => [r.itemId, r.deal])).toEqual([
      [BLADE, { suffixId: 0, kind: "rest", off: 60 }],
      [CLOTH, { suffixId: 0, kind: "vendor", off: 88.9 }],
      [RING, { suffixId: 7001, kind: "rest", off: 88.9 }],
    ]);
  });

  it("names items and suffixes by the site's one rule, and can be searched by them", async () => {
    const FERN = 900_004;
    await pg.db.execute(sql`
      INSERT INTO auctions.game_items (item_id, name, quality, class_id, subclass_id, inventory_type, item_level, required_level, named_by)
      VALUES (${FERN}, 'Made-up Fern', 1, 7, 9, 'NON_EQUIP', 5, 0, 'game') ON CONFLICT DO NOTHING`);
    await pg.db.execute(sql`INSERT INTO auctions.game_suffixes (suffix_id, name) VALUES (7009, 'of the Test') ON CONFLICT DO NOTHING`);
    await snapshot(new Date(now.getTime() + 60_000), [[RING, [10_000, ...above(90_000)], 7009], [FERN, [10_000, ...above(90_000)]]], true);
    const { rows } = await deals({}, { by: "name", descending: false });
    expect(rows.map((r) => [r.itemId, r.name, r.namedBy, r.suffixName])).toEqual([
      [FERN, "Made-up Fern", "game", null],
      [RING, `Item ${RING}`, null, "of the Test"],
    ]);
    expect((await deals({ query: "fern" })).rows.map((r) => r.itemId)).toEqual([FERN]);
  });

  it("is null for a market without Blizzard data", async () => {
    expect(await listDeals(pg.db, { marketId: marketId + 1, sort: BY_GAIN })).toBeNull();
  });
});
