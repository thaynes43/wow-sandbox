import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { findMarket, getLatestListingCounts, seedSampleData } from "@wow/auctions";
import { startTestPostgres, type TestPostgres } from "@wow/db/testing";
import { findRecipe } from "./data/index.js";
import { priceProfession, priceRecipes } from "./prices.js";

// The whole way from the database to a margin, on made-up prices: the seed's
// scans for one market, a Blizzard snapshot written here for the other.

let pg: TestPostgres;
let alliance: number;
let horde: number;

const BELT = findRecipe(18402)!; // 3 Bolt of Runecloth, 1 Rune Thread
const BOLT = 14048;
const CLOTH = 14047;

beforeAll(async () => {
  pg = await startTestPostgres();
  await seedSampleData(pg.db);
  alliance = (await findMarket(pg.db, "us-normal-alliance"))!.id;
  horde = (await findMarket(pg.db, "us-normal-horde"))!.id;

  const snapshot = await pg.db.execute(sql`
    INSERT INTO auctions.api_snapshots (market_id, fetched_at, expires_at)
    VALUES (${horde}, now(), now() + interval '29 days') RETURNING id, fetched_at::text, expires_at::text`);
  const { id, fetched_at: fetchedAt, expires_at: expiresAt } = snapshot.rows[0]!;
  const rows: { item: number; suffix?: number; auctions: number; levels: [number, number][] }[] = [
    { item: BELT.makes!, auctions: 4, levels: [[20_000, 1], [21_000, 3]] },
    { item: BELT.makes!, suffix: 7001, auctions: 9, levels: [[10, 9]] },
    { item: CLOTH, auctions: 3, levels: [[100, 10], [200, 90]] },
    { item: BOLT, auctions: 2, levels: [[900, 40]] },
  ];
  for (const r of rows) {
    const quantity = r.levels.reduce((sum, [, q]) => sum + q, 0);
    await pg.db.execute(sql`
      INSERT INTO auctions.api_item_prices (snapshot_id, market_id, fetched_at, expires_at, item_id, suffix_id, auctions, quantity, min_unit_buyout, median_unit_buyout)
      VALUES (${id}, ${horde}, ${fetchedAt}, ${expiresAt}, ${r.item}, ${r.suffix ?? 0}, ${r.auctions}, ${quantity}, ${r.levels[0]![0]}, ${r.levels[0]![0]})`);
    for (const [price, q] of r.levels) {
      await pg.db.execute(sql`
        INSERT INTO auctions.api_price_levels (snapshot_id, market_id, fetched_at, expires_at, item_id, suffix_id, unit_price, quantity)
        VALUES (${id}, ${horde}, ${fetchedAt}, ${expiresAt}, ${r.item}, ${r.suffix ?? 0}, ${price}, ${q})`);
    }
  }
});
afterAll(async () => pg?.stop());

describe("auction counts", () => {
  it("come from the market's newest source with price levels", async () => {
    const counts = await getLatestListingCounts(pg.db, { marketId: horde, itemIds: [BELT.makes!, CLOTH, 1] });
    expect(counts).toHaveLength(3);
    expect(counts).toEqual(
      expect.arrayContaining([
        { itemId: BELT.makes!, suffixId: 0, auctions: 4 },
        { itemId: BELT.makes!, suffixId: 7001, auctions: 9 },
        { itemId: CLOTH, suffixId: 0, auctions: 3 },
      ]),
    );
    expect((await getLatestListingCounts(pg.db, { marketId: alliance, itemIds: [2589] }))[0]?.auctions).toBeGreaterThan(0);
    expect(await getLatestListingCounts(pg.db, { marketId: horde, itemIds: [0, -1, 1.5] })).toEqual([]);
  });
});

describe("priceRecipes", () => {
  it("works out a margin from Blizzard's prices and the vendor's", async () => {
    const { crafts, sources, asOf } = await priceRecipes(pg.db, horde, [BELT]);
    // 15 cloth: 10 at 1s and 5 at 2s. Thread: 50s from a vendor. Belt: 2g less 5%.
    expect(crafts[0]).toMatchObject({ cost: 2000 + 5000, sale: { unitPrice: 20_000, auctions: 4, quantity: 4, net: 19_000 }, margin: 12_000 });
    expect(sources).toEqual(["blizzard"]);
    expect(asOf).toBeInstanceOf(Date);
  });

  it("prices several crafts by walking further up the listings", async () => {
    const { crafts } = await priceRecipes(pg.db, horde, [BELT], { crafts: 4 });
    // 12 bolts: 60 cloth would be 10 at 1s and 50 at 2s, 1g 10s, against 1g 8s for bolts.
    expect(crafts[0]!.materials[0]).toMatchObject({ how: "buy", quantity: 12, cost: 10_800 });
  });
});

describe("priceProfession", () => {
  it("keeps to the skill, makes materials only as allowed, and sorts", async () => {
    const request = { profession: "Tailoring", skill: 210, sort: "margin" } as const;
    const { crafts } = await priceProfession(pg.db, horde, request);
    expect(crafts.length).toBeGreaterThan(100);
    expect(crafts.every((c) => c.recipe.profession === "Tailoring" && c.recipe.skill! <= 210 && c.recipe.learned.length > 0)).toBe(true);
    expect(crafts[0]!.recipe.id).toBe(BELT.id);
    expect(crafts[0]!.materials[0]!.how).toBe("make");

    const beginner = await priceProfession(pg.db, horde, { ...request, skill: 1 });
    expect(beginner.crafts.length).toBeGreaterThan(0);
    expect(beginner.crafts.every((c) => c.recipe.skill === 1)).toBe(true);
  });

  it("does not use other professions when told not to", async () => {
    const steel = (ownOnly: boolean) => priceProfession(pg.db, alliance, { profession: "Blacksmithing", skill: 300, sort: "name", ownOnly });
    const uses = async (ownOnly: boolean) =>
      (await steel(ownOnly)).crafts.some((c) => c.materials.some((m) => m.how === "make" && m.recipe.profession !== "Blacksmithing"));
    expect(await uses(false)).toBe(true);
    expect(await uses(true)).toBe(false);
  });

  it("says so when the market has no prices", async () => {
    await pg.db.execute(sql`INSERT INTO auctions.markets (region, ruleset, faction) VALUES ('us', 'pvp', 'horde')`);
    const empty = (await findMarket(pg.db, "us-pvp-horde"))!.id;
    const { crafts, asOf, sources } = await priceProfession(pg.db, empty, { profession: "Cooking", skill: 300, sort: "margin" });
    expect(asOf).toBeNull();
    expect(sources).toEqual([]);
    expect(crafts.every((c) => c.margin === null)).toBe(true);
  });
});
