import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { findMarket, getUsualPrices, seedSampleData } from "@wow/auctions";
import { startTestPostgres, type TestPostgres } from "@wow/db/testing";
import { findItem, findRecipe, RECIPES, type RecipeRow } from "./data/index.js";
import { nameUnrecorded, recommendNow } from "./recommend-now.js";
import type { Crafter } from "./recommend.js";

// From the database to a recommendation, on made-up prices.

let pg: TestPostgres;
let horde: number;

const BELT = findRecipe(18402)!; // Runecloth Belt, trainer, 210: 3 Bolt of Runecloth, 1 Rune Thread
const CLOTH = 14047;
const DAY = 24 * 60;
const tailor: Crafter = { professions: [{ profession: "Tailoring", skill: 300 }], recipes: [] };

/** A Blizzard snapshot so many minutes old, with levels only when it is the newest. */
async function snapshot(minutesAgo: number, rows: { item: number; auctions: number; price: number; units: number }[], levels = false): Promise<void> {
  const made = await pg.db.execute(sql`
    INSERT INTO auctions.api_snapshots (market_id, fetched_at, expires_at)
    VALUES (${horde}, now() - make_interval(mins => ${minutesAgo}), now() - make_interval(mins => ${minutesAgo}) + interval '29 days')
    RETURNING id, fetched_at::text AS f, expires_at::text AS e`);
  const { id, f, e } = made.rows[0]!;
  for (const r of rows) {
    await pg.db.execute(sql`
      INSERT INTO auctions.api_item_prices (snapshot_id, market_id, fetched_at, expires_at, item_id, suffix_id, auctions, quantity, min_unit_buyout, median_unit_buyout)
      VALUES (${id}, ${horde}, ${f}, ${e}, ${r.item}, 0, ${r.auctions}, ${r.units}, ${r.price}, ${r.price})`);
    if (levels) {
      await pg.db.execute(sql`
        INSERT INTO auctions.api_price_levels (snapshot_id, market_id, fetched_at, expires_at, item_id, suffix_id, unit_price, quantity)
        VALUES (${id}, ${horde}, ${f}, ${e}, ${r.item}, 0, ${r.price}, ${r.units})`);
    }
  }
}

beforeAll(async () => {
  pg = await startTestPostgres();
  await seedSampleData(pg.db);
  horde = (await findMarket(pg.db, "us-normal-horde"))!.id;
  // Usually 2g. The cheap ones just sold out: 9g now, for the fourth time today.
  for (const days of [9, 3, 2]) await snapshot(days * DAY, [{ item: BELT.makes!, auctions: 50, price: days === 9 ? 1 : 20_000, units: 50 }]);
  for (const minutes of [3, 2, 1]) await snapshot(minutes, [{ item: BELT.makes!, auctions: 50, price: 90_000, units: 50 }]);
  await snapshot(
    0,
    [
      { item: BELT.makes!, auctions: 50, price: 90_000, units: 50 },
      { item: CLOTH, auctions: 40, price: 100, units: 5000 },
    ],
    true,
  );
});
afterAll(async () => pg?.stop());

describe("the usual price", () => {
  it("weighs days, not snapshots, and forgets after a week", async () => {
    const usual = (itemIds: number[]) => getUsualPrices(pg.db, { marketId: horde, itemIds, source: "blizzard" });
    expect(await usual([BELT.makes!, CLOTH, 1])).toEqual(new Map([[BELT.makes!, 20_000], [CLOTH, 100]]));
    expect(await usual([])).toEqual(new Map());
  });

  it("does not mix sources, and reads complete scans only", async () => {
    const at = () => getUsualPrices(pg.db, { marketId: horde, itemIds: [CLOTH], source: "upload" });
    expect((await at()).size).toBe(0);
    const scan = async (hoursAgo: number, price: number, complete: boolean) => {
      const made = await pg.db.execute(sql`
        INSERT INTO auctions.scans (market_id, scanned_at, source, complete) VALUES (${horde}, now() - make_interval(hours => ${hoursAgo}), 'upload', ${complete}) RETURNING id, scanned_at::text AS at`);
      await pg.db.execute(sql`
        INSERT INTO auctions.scan_item_summaries (scan_id, market_id, scanned_at, item_id, suffix_id, auctions, quantity, min_unit_buyout)
        VALUES (${made.rows[0]!.id}, ${horde}, ${made.rows[0]!.at}, ${CLOTH}, 0, 1, 1, ${price})`);
    };
    await scan(60, 300, true);
    await scan(50, 7, false);
    expect(await at()).toEqual(new Map([[CLOTH, 300]]));
    await pg.db.execute(sql`DELETE FROM auctions.scans WHERE source = 'upload'`);
  });
});

describe("recommendNow", () => {
  it("ranks the three ways at the newest prices, with a spike held down", async () => {
    const { modes, sources, asOf, batches } = await recommendNow(pg.db, horde, tailor, { crafts: 1 });
    expect(sources).toEqual(["blizzard"]);
    expect(asOf).toBeInstanceOf(Date);
    const belt = (mode: keyof typeof modes) => modes[mode].ready.find((r) => r.recipe.id === BELT.id);
    // 15 cloth at 1s each, thread from a vendor at 50s; 2g less 5%, not 9g.
    expect(belt("buy_all")).toMatchObject({ cost: 6500, sale: { unitPrice: 20_000, askingNow: 90_000, net: 19_000 }, adds: 12_500 });
    // Looted cloth would bring 15s less the cut.
    expect(belt("farm_all")).toMatchObject({ cost: 5000, worth: 1425, margin: 14_000, adds: 12_575 });
    expect(belt("farm_some")).toBeUndefined();

    const all = batches("buy_all", BELT);
    expect(all.map((b) => [b.craft.crafts, b.deepEnough])).toEqual([[1, true], [5, true], [20, false]]);
    expect(all[1]!.craft.cost).toBe(5 * 6500);
  });

  it("uses only what the person can do", async () => {
    const low = await recommendNow(pg.db, horde, { professions: [{ profession: "Tailoring", skill: 200 }], recipes: [] }, { crafts: 1 });
    expect(Object.values(low.modes).flatMap((m) => [...m.ready, ...m.toLearn]).some((r) => r.recipe.id === BELT.id)).toBe(false);
    const nobody = await recommendNow(pg.db, horde, { professions: [], recipes: [] }, { crafts: 1 });
    expect(nobody.modes.buy_all).toEqual({ ready: [], toLearn: [], sellAsIs: [], tooFewListed: 0 });
  });

  it("finds nothing, and says so, in a market without prices", async () => {
    await pg.db.execute(sql`INSERT INTO auctions.markets (region, ruleset, faction) VALUES ('us', 'pvp', 'horde')`);
    const empty = (await findMarket(pg.db, "us-pvp-horde"))!.id;
    const { modes, asOf, sources } = await recommendNow(pg.db, empty, tailor, { crafts: 1 });
    expect([asOf, sources]).toEqual([null, []]);
    expect(modes.farm_all).toEqual({ ready: [], toLearn: [], sellAsIs: [], tooFewListed: 0 });
  });
});

describe("names", () => {
  it("follow the site's one rule for crafted items the recipe file could not name", async () => {
    // Every item in the file has a name today, so these are made up, as if a new build had brought them.
    expect(RECIPES.filter((r) => r.makes !== null && findItem(r.makes)!.quality === null)).toEqual([]);
    const [mine, blizzards, games] = [900201, 900202, 900203].map((makes): RecipeRow => ({ ...BELT, makes })) as [RecipeRow, RecipeRow, RecipeRow];
    await pg.db.execute(sql`
      INSERT INTO auctions.game_items (item_id, name, quality, class_id, subclass_id, inventory_type, named_by)
      SELECT id, 'Game Name', 2, 4, 1, 'WAIST', 'game' FROM unnest(ARRAY[${mine.makes}, ${blizzards.makes}, ${games.makes}]::int[]) AS id`);
    await pg.db.execute(sql`INSERT INTO auctions.items (id, name, quality) VALUES (${mine.makes}, 'Uploaded Name', 3)`);
    for (const r of [mine, blizzards])
      await pg.db.execute(sql`
        INSERT INTO auctions.api_item_names (item_id, found, name, quality, fetched_at, expires_at)
        VALUES (${r.makes}, true, 'Live Name', 4, now(), now() + interval '1 day')`);
    const shown = [mine, blizzards, games, BELT].map((recipe) => ({ recipe }));
    expect(await nameUnrecorded(pg.db, shown)).toEqual(
      new Map([
        [mine.makes, { name: "Uploaded Name", quality: 3 }],
        [blizzards.makes, { name: "Live Name", quality: 4 }],
        [games.makes, { name: "Game Name", quality: 2 }],
      ]),
    );
    expect((await nameUnrecorded(pg.db, [])).size).toBe(0);
  });
});
