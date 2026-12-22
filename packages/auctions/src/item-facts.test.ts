import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { startTestPostgres, type TestPostgres } from "@wow/db/testing";
import { getItemOverview } from "./blizzard-queries.js";
import { itemFact, joinItemFacts, suffixName } from "./item-facts.js";
import { listAuctionCategories } from "./browse/categories.js";
import { browseAuctions } from "./browse/query.js";
import { parseItem } from "./feed/items.js";
import { ensureMarket, storeItems, writeSnapshot } from "./feed/store.js";
import { findItemDetails } from "./item-details.js";
import { getItemNames } from "./item-names.js";
import { getItemPrices, getLatestScan, searchItems } from "./queries.js";
import { itemRecord } from "./testing/item-record.js";

// The one rule for what an item is called and what it is (ADR-011), and that
// every reader follows it. All names and prices are made up.

let pg: TestPostgres;
let market: number;

/** What every source says about each item. Item 900004 is known by its category only, 900005 by nobody. */
const UPLOADED = 900001;
const BLIZZARDS = 900002;
const GAMES = 900003;
const PLACED = 900004;
const UNKNOWN = 900005;
const ADDONS = 900006;
const NEVER_LISTED = 900007;

beforeAll(async () => {
  pg = await startTestPostgres();
  market = await ensureMarket(pg.db, { slug: "us-normal-alliance", region: "us", ruleset: "normal", rulesetId: 2, faction: "alliance", houseId: 4001 });
  await pg.db.execute(sql`INSERT INTO auctions.game_item_categories (class_id, class, subclass_id, subclass, hidden) VALUES
    (4, 'Armor', 0, 'Miscellaneous', true), (4, 'Armor', 1, 'Cloth', false), (7, 'Trade Goods', 9, 'Herb', true), (12, 'Quest', 0, 'Quest', true)`);
  await pg.db.execute(sql`INSERT INTO auctions.game_items (item_id, name, quality, class_id, subclass_id, inventory_type, item_level, required_level, named_by) VALUES
    (${UPLOADED}, 'Game Otter Hat', 1, 4, 1, 'HEAD', 10, 5, 'game'),
    (${BLIZZARDS}, 'Game Otter Cape', 1, 7, 9, 'NON_EQUIP', 10, 5, 'game'),
    (${GAMES}, 'Game Otter Cloak', 2, 4, 1, 'CLOAK', 20, 15, 'game'),
    (${PLACED}, NULL, NULL, 7, 9, 'NON_EQUIP', NULL, NULL, NULL),
    (${ADDONS}, 'Addon Otter Ring', 3, 4, 0, 'FINGER', 37, 32, 'allthethings'),
    (${NEVER_LISTED}, 'Monster - Otter', 0, 12, 0, 'NON_EQUIP', 1, 0, 'game')`);
  await pg.db.execute(sql`INSERT INTO auctions.game_suffixes VALUES (7001, 'of the Otter')`);
  await pg.db.execute(sql`INSERT INTO auctions.items (id, name, quality) VALUES (${UPLOADED}, 'Uploaded Otter Hat', NULL)`);
  await storeItems(pg.db, [
    parseItem(UPLOADED, itemRecord({ id: UPLOADED, name: "Blizzard Otter Hat", quality: "RARE", class: [4, "Armor"], subclass: [1, "Cloth"], slot: ["HEAD", "Head"], level: 11, requiredLevel: 6 })),
    parseItem(BLIZZARDS, itemRecord({ id: BLIZZARDS, name: "Blizzard Otter Cape", quality: "EPIC", class: [4, "Armor"], subclass: [1, "Cloth"], slot: ["CLOAK", "Back"], level: 50 })),
    ...[GAMES, PLACED, UNKNOWN, ADDONS].map((id) => parseItem(id, null)),
  ]);
  const listed: [number, number][] = [[UPLOADED, 0], [BLIZZARDS, 0], [GAMES, 0], [PLACED, 0], [UNKNOWN, 0], [ADDONS, 7001], [ADDONS, 7002]];
  await writeSnapshot(pg.db, {
    marketId: market,
    houseId: 4001,
    fetchedAt: new Date(),
    auctionsModifiedAt: new Date(),
    commoditiesModifiedAt: new Date(),
    auctionCount: 10,
    commodityCount: 0,
    skippedCount: 0,
    rows: listed.map(([itemId, suffixId], n) => ({ itemId, suffixId, auctions: suffixId === 7001 ? 9 : 5, quantity: 9, minUnitBuyout: 100 + n, medianUnitBuyout: 200 + n, thirdUnitBuyout: 150 + n, middleUnitBuyout: 180 + n })),
    levels: [],
  });
});
afterAll(async () => pg?.stop());

const factsOf = (id: number) => sql`
  SELECT ${sql.join(Object.entries(itemFact).map(([key, value]) => sql`${value} AS ${sql.identifier(key)}`), sql`, `)}
    FROM (SELECT ${id}::int AS id) q ${joinItemFacts(sql`q.id`)}`;
const facts = async (id: number) => (await pg.db.execute(factsOf(id))).rows;

describe("item facts", () => {
  it("takes each fact from the first source that has it: uploads, Blizzard, the game, AllTheThings", async () => {
    // The upload has a name but no quality, so the quality is Blizzard's.
    expect(await facts(UPLOADED)).toEqual([
      { name: "Uploaded Otter Hat", namedBy: "upload", quality: 3, classId: 4, class: "Armor", subclassId: 1, subclass: "Cloth", subclassHidden: false, slot: "HEAD", itemLevel: 11, requiredLevel: 6 },
    ]);
    // Blizzard's record wins in every column, and its silence on a level means none is needed.
    expect(await facts(BLIZZARDS)).toEqual([
      { name: "Blizzard Otter Cape", namedBy: "blizzard", quality: 4, classId: 4, class: "Armor", subclassId: 1, subclass: "Cloth", subclassHidden: false, slot: "CLOAK", itemLevel: 50, requiredLevel: 0 },
    ]);
    expect(await facts(GAMES)).toMatchObject([{ name: "Game Otter Cloak", namedBy: "game", quality: 2, requiredLevel: 15 }]);
    expect(await facts(ADDONS)).toMatchObject([{ name: "Addon Otter Ring", namedBy: "allthethings", quality: 3, subclassHidden: true }]);
    expect(await facts(PLACED)).toMatchObject([{ name: null, namedBy: null, quality: null, class: "Trade Goods", subclass: "Herb" }]);
  });

  it("is one empty row for an item nobody knows, so no list loses it", async () => {
    const [row, ...more] = await facts(UNKNOWN);
    expect(more).toEqual([]);
    expect(Object.values(row!).every((v) => v === null)).toBe(true);
  });

  it("falls back to the game's name when Blizzard's record expires", async () => {
    await pg.db.transaction(async (tx) => {
      await tx.execute(sql`UPDATE auctions.api_item_names SET expires_at = fetched_at + interval '1 microsecond' WHERE item_id = ${BLIZZARDS}`);
      const { rows } = await tx.execute(factsOf(BLIZZARDS));
      expect(rows).toMatchObject([{ name: "Game Otter Cape", namedBy: "game", quality: 1, class: "Trade Goods" }]);
      tx.rollback();
    }).catch((error: unknown) => {
      if (!(error instanceof Error && error.message.includes("Rollback"))) throw error;
    });
  });

});

describe("suffix names", () => {
  const suffix = async (id: number) => (await pg.db.execute(sql`SELECT ${suffixName(sql`${id}::int`)} AS name`)).rows[0]!.name;

  it("are the game's, else what uploads call the suffix on any item", async () => {
    await pg.db.execute(sql`INSERT INTO auctions.item_variants (item_id, suffix_id, suffix_name) VALUES (900100, 7001, 'of the Wrong Name'), (900100, 7003, 'of Uploads')`);
    expect([await suffix(7001), await suffix(7003), await suffix(7002), await suffix(0)]).toEqual(["of the Otter", "of Uploads", null, null]);
  });
});

describe("every reader follows the rule", () => {
  const NAMES: [number, string, string | null][] = [
    [UPLOADED, "Uploaded Otter Hat", "upload"],
    [BLIZZARDS, "Blizzard Otter Cape", "blizzard"],
    [GAMES, "Game Otter Cloak", "game"],
    [PLACED, `Item ${PLACED}`, null],
    [UNKNOWN, `Item ${UNKNOWN}`, null],
    [ADDONS, "Addon Otter Ring", "allthethings"],
  ];

  it("the auction browser, with search, category and level filters", async () => {
    const browse = async (filters: object = {}) => (await browseAuctions(pg.db, { marketId: market, sort: { by: "name", descending: false }, filters }))!;
    const { rows } = await browse();
    expect(rows.map((r) => [r.itemId, r.name, r.namedBy]).sort((a, b) => Number(a[0]) - Number(b[0]))).toEqual(NAMES);
    expect(rows.find((r) => r.itemId === ADDONS)).toMatchObject({ category: "Armor", leadSuffixId: 7001, leadSuffixName: "of the Otter", requiredLevel: 32 });
    expect((await browse({ query: "addon otter" })).rows.map((r) => r.itemId)).toEqual([ADDONS]);
    // The name shown is what is searched, not one another source would give.
    expect((await browse({ query: "game otter hat" })).total).toBe(0);
    expect((await browse({ category: { classId: 7, subclassId: 9 } })).rows.map((r) => r.itemId)).toEqual([PLACED]);
    expect((await browse({ category: "none" })).rows.map((r) => r.itemId)).toEqual([UNKNOWN]);
    // Only what no source knows is left out as unknown.
    expect(await browse({ levelMin: 30, levelMax: 40 })).toMatchObject({ total: 1, unknown: 2 });
    expect(await listAuctionCategories(pg.db, market)).toMatchObject({
      categories: [{ name: "Armor", items: 4 }, { name: "Trade Goods", items: 1 }],
      uncategorized: 1,
    });
  });

  it("item pages, with suffix names", async () => {
    for (const [id, name, namedBy] of NAMES) expect(await getItemOverview(pg.db, id, market), name).toMatchObject({ name, namedBy, nameKnown: namedBy !== null });
    expect((await getItemOverview(pg.db, ADDONS, market))!.variants).toEqual([
      { suffixId: 7001, suffixName: "of the Otter" },
      { suffixId: 7002, suffixName: null },
    ]);
    // An item the game names has a page before anyone lists it; an id nobody knows has none.
    expect(await getItemOverview(pg.db, NEVER_LISTED, market)).toMatchObject({ name: "Monster - Otter", variants: [] });
    expect(await getItemOverview(pg.db, 900999, market)).toBeNull();
  });

  it("names for other sections, without the ones nobody can give", async () => {
    const names = await getItemNames(pg.db, NAMES.map(([id]) => id));
    expect([...names].map(([id, { name }]) => [id, name]).sort((a, b) => Number(a[0]) - Number(b[0]))).toEqual(NAMES.filter(([, , by]) => by).map(([id, name]) => [id, name]));
    expect(names.get(UPLOADED)!.quality).toBe(3);
  });

  it("search, without the items no player ever meets", async () => {
    const search = async (query: string) => (await searchItems(pg.db, { query, marketId: market })).map((h) => [h.id, h.name]);
    expect((await search("otter")).sort((a, b) => Number(a[0]) - Number(b[0]))).toEqual(NAMES.filter(([, , by]) => by).map(([id, name]) => [id, name]));
    expect(await search("Game Otter Hat")).toEqual([]);
    expect(await search(String(UNKNOWN))).toEqual([[UNKNOWN, `Item ${UNKNOWN}`]]);
    expect(await search(String(NEVER_LISTED))).toEqual([[NEVER_LISTED, "Monster - Otter"]]);
  });

  it("uploaded scans", async () => {
    await pg.db.execute(sql`
      WITH scan AS (INSERT INTO auctions.scans (market_id, scanned_at, source) VALUES (${market}, now(), 'upload') RETURNING id, market_id, scanned_at),
      variant AS (INSERT INTO auctions.item_variants (item_id, suffix_id) VALUES (${ADDONS}, 7001), (${GAMES}, 0) RETURNING item_id, suffix_id)
      INSERT INTO auctions.scan_item_summaries (scan_id, market_id, scanned_at, item_id, suffix_id, auctions, quantity, min_unit_buyout, median_unit_buyout)
      SELECT scan.*, variant.*, 1, 1, 50, 50 FROM scan, variant`);
    expect((await getLatestScan(pg.db, { marketId: market }))!.rows.map((r) => [r.name, r.suffixName])).toEqual([
      ["Addon Otter Ring", "of the Otter"],
      ["Game Otter Cloak", null],
    ]);
    expect(await getItemPrices(pg.db, { itemId: ADDONS, marketId: market })).toMatchObject([{ suffixId: 7001, suffixName: "of the Otter" }]);
  });
});

describe("what is known without Blizzard's record", () => {
  it("is the name, kind, slot and levels, in the game's words", async () => {
    // As in the game: a ring does not say "Miscellaneous", and a cloak not that it is cloth.
    expect(await findItemDetails(pg.db, ADDONS)).toEqual({
      status: "no_record",
      known: { id: ADDONS, name: "Addon Otter Ring", quality: 3, slot: "Finger", itemLevel: 37, requiredLevel: 32, namedBy: "allthethings" },
    });
    expect(await findItemDetails(pg.db, GAMES)).toMatchObject({ known: { slot: "Back", itemLevel: 20 } });
    expect((await findItemDetails(pg.db, GAMES) as { known: object }).known).not.toHaveProperty("type");
  });

  it("is only the category when nobody names the item, and nothing when nobody knows it", async () => {
    expect(await findItemDetails(pg.db, PLACED)).toEqual({ status: "no_record", known: { id: PLACED, name: null, quality: null, category: "Trade Goods: Herb", namedBy: null } });
    expect(await findItemDetails(pg.db, UNKNOWN)).toEqual({ status: "no_record", known: null });
  });

  it("comes for an item nobody has asked Blizzard about, too", async () => {
    expect(await findItemDetails(pg.db, NEVER_LISTED)).toEqual({ status: "not_yet", known: { id: NEVER_LISTED, name: "Monster - Otter", quality: 0, category: "Quest", namedBy: "game" } });
  });

  it("does not come with a record", async () => {
    expect(await findItemDetails(pg.db, BLIZZARDS)).toMatchObject({ status: "found", details: { name: "Blizzard Otter Cape" } });
  });
});
