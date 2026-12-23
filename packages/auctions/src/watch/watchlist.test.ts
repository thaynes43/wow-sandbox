import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { startTestPostgres, type TestPostgres } from "@wow/db/testing";
import { ensureMarket } from "../feed/store.js";
import { purgeExpiredApiData } from "../queries.js";
import { writeListings, type Listing } from "../testing/listings.js";
import {
  countWatches,
  findWatch,
  listWatches,
  markWatchesSeen,
  namedHits,
  removeWatch,
  saveWatch,
  shownWatches,
  watchedItems,
  WATCH_LIMITS,
  type Watch,
} from "./watchlist.js";

// Watchlists on a made-up market: that nobody can read or change another
// person's, what qualifies, and that no listing is new twice.

const HOUR = 60 * 60 * 1000;
const BLADE = 900_001;
const CLOTH = 900_002;
const RING = 900_003;

let pg: TestPostgres;
let marketId: number;
let ada: string;
let ben: string;
const start = Date.now() - 80 * HOUR;
const hour = (n: number) => new Date(start + n * HOUR);

/** Fills an item up to five auctions that agree, so the ones below it are a deal. */
const others = (price: number) => [0, 1, 2, 3, 4].map((n) => price + n * 100);

const snapshot = (at: Date, listings: Listing[]) => writeListings(pg.db, { at, listings });

async function person(name: string): Promise<string> {
  const result = await pg.db.execute(sql`INSERT INTO users (email, display_name) VALUES (${`${name}@example.test`}, ${name}) RETURNING id`);
  return String(result.rows[0]!.id);
}

const watch = (userId: string, itemId: number, over: { suffixId?: number | null; target?: number | null } = {}) =>
  saveWatch(pg.db, { userId, marketId, itemId, suffixId: over.suffixId ?? null, target: over.target ?? null });
const watches = (userId: string) => listWatches(pg.db, { userId });
const counts = async (userId: string) => {
  const { watching, qualifying, fresh } = await countWatches(pg.db, userId);
  return [watching, qualifying, fresh];
};
/** What opening the page does: show the list, then remember it. */
async function look(userId: string): Promise<Watch[]> {
  const list = await watches(userId);
  await markWatchesSeen(pg.db, { userId, shown: shownWatches(list) });
  return list;
}

beforeAll(async () => {
  pg = await startTestPostgres();
  marketId = await ensureMarket(pg.db, { slug: "us-normal-alliance", region: "us", ruleset: "normal", rulesetId: 2, faction: "alliance", houseId: 4001 });
});
afterAll(async () => {
  await pg?.stop();
});
beforeEach(async () => {
  await pg.db.execute(sql`TRUNCATE users, auctions.api_snapshots CASCADE`);
  ada = await person("ada");
  ben = await person("ben");
});

describe("a watchlist is private", () => {
  beforeEach(async () => {
    await snapshot(hour(0), [
      [BLADE, [20_000, ...others(100_000)]],
      [CLOTH, others(500)],
    ]);
    await watch(ada, BLADE);
    await watch(ben, CLOTH, { target: 500 });
  });

  it("shows each person their own watches only", async () => {
    expect((await watches(ada)).map((w) => w.itemId)).toEqual([BLADE]);
    expect((await watches(ben)).map((w) => w.itemId)).toEqual([CLOTH]);
    expect([...(await watchedItems(pg.db, { userId: ada, marketId })).keys()]).toEqual([BLADE]);
    expect(await findWatch(pg.db, { userId: ada, marketId, itemId: CLOTH, suffixId: null })).toBeNull();
    const nobody = "00000000-0000-4000-8000-000000000000";
    expect(await watches(nobody)).toEqual([]);
    expect(await counts(nobody)).toEqual([0, 0, 0]);
  });

  it("lets nobody remove or change another's", async () => {
    const [bens] = await watches(ben);
    expect(await removeWatch(pg.db, { userId: ada, id: bens!.id })).toBe(false);
    expect(await removeWatch(pg.db, { userId: ada, id: "not-an-id" })).toBe(false);
    // The same item is a watch of her own, not a change of his.
    expect(await watch(ada, CLOTH, { target: 1 })).toMatchObject({ status: "saved" });
    expect((await watches(ben)).map((w) => w.target)).toEqual([500]);
    expect(await removeWatch(pg.db, { userId: ben, id: bens!.id })).toBe(true);
    expect(await watches(ben)).toEqual([]);
    expect((await watches(ada)).map((w) => w.itemId).sort()).toEqual([BLADE, CLOTH]);
  });

  it("lets nobody mark another's heads up as seen, or bring it back", async () => {
    const shown = shownWatches(await watches(ben));
    await markWatchesSeen(pg.db, { userId: ada, shown });
    expect(await counts(ben)).toEqual([1, 1, 1]);
    await markWatchesSeen(pg.db, { userId: ben, shown });
    expect(await counts(ben)).toEqual([1, 1, 0]);
    await markWatchesSeen(pg.db, { userId: ada, shown: shown.map((w) => ({ ...w, hits: [{ suffixId: 0, unitPrice: 99_999 }] })) });
    expect(await counts(ben)).toEqual([1, 1, 0]);
    expect(await counts(ada)).toEqual([1, 1, 1]);
  });

  it("goes with its owner", async () => {
    await look(ada);
    await pg.db.execute(sql`DELETE FROM users WHERE id = ${ada}`);
    expect((await pg.db.execute(sql`SELECT user_id FROM auctions.watches`)).rows).toEqual([{ user_id: ben }]);
    expect((await pg.db.execute(sql`SELECT count(*)::int AS n FROM auctions.api_watch_seen`)).rows).toEqual([{ n: 0 }]);
  });
});

describe("saving a watch", () => {
  beforeEach(async () => {
    await snapshot(hour(0), [[RING, others(1_000), 7001], [BLADE, others(100)]]);
  });

  it("changes the target of a watch that is there, and keeps variants apart from the whole item", async () => {
    const first = await watch(ada, RING);
    expect(await watch(ada, RING, { target: 900 })).toEqual(first);
    await watch(ada, RING, { suffixId: 7001 });
    expect((await watches(ada)).map((w) => [w.suffixId, w.target])).toEqual([[null, 900], [7001, null]]);
    expect(await watchedItems(pg.db, { userId: ada, marketId })).toEqual(new Map([[RING, [null, 7001]]]));
  });

  it("refuses items and variants nobody knows, and targets that are no price", async () => {
    for (const id of [1, 0, -5, 1.5, 3_000_000_000]) expect(await watch(ada, id)).toEqual({ status: "unknown_item" });
    expect(await watch(ada, RING, { suffixId: 7999 })).toEqual({ status: "unknown_item" });
    for (const target of [0, -1, 1.5, Number.NaN, WATCH_LIMITS.target + 1]) {
      expect(await saveWatch(pg.db, { userId: ada, marketId, itemId: RING, suffixId: null, target })).toEqual({ status: "bad_target" });
    }
    expect(await watches(ada)).toEqual([]);
  });

  it("stops at the limit, also for two at once, and still changes what is there", async () => {
    await pg.db.execute(sql`
      INSERT INTO auctions.watches (user_id, market_id, item_id) SELECT ${ada}, ${marketId}, n FROM generate_series(1, ${WATCH_LIMITS.perPerson - 1}) n`);
    const both = await Promise.all([watch(ada, RING), watch(ada, BLADE)]);
    expect(both.map((r) => r.status).sort()).toEqual(["full", "saved"]);
    const kept = both[0]!.status === "saved" ? RING : BLADE;
    expect(await watch(ada, kept, { target: 5 })).toMatchObject({ status: "saved" });
    expect(await watch(ben, RING)).toMatchObject({ status: "saved" });
  });
});

describe("what qualifies", () => {
  it("is a price at the target or less, with how many there are and what they cost", async () => {
    await snapshot(hour(0), [
      [BLADE, [100, 100, 150, 300]],
      [CLOTH, [500]],
    ]);
    await watch(ada, BLADE, { target: 150 });
    await watch(ada, CLOTH, { target: 499 });
    const [blade, cloth] = await watches(ada);
    expect(blade).toMatchObject({ itemId: BLADE, hits: [{ suffixId: 0, unitPrice: 100, isNew: true }], atTarget: { units: 3, cost: 350 }, deal: null, isNew: true });
    expect(cloth).toMatchObject({ itemId: CLOTH, hits: [], atTarget: null, lowest: { unitPrice: 500 }, isNew: false });
    expect(await counts(ada)).toEqual([2, 1, 1]);
  });

  it("without a target is a deal, in the variant watched or in any", async () => {
    await snapshot(hour(0), [
      [RING, others(90_000), 7001],
      [RING, [10_000, ...others(80_000)], 7002],
    ]);
    await watch(ada, RING);
    await watch(ada, RING, { suffixId: 7001 });
    await watch(ben, RING, { suffixId: 7002 });
    const [any, plain] = await watches(ada);
    expect(any).toMatchObject({ suffixId: null, hits: [{ suffixId: 7002, unitPrice: 10_000 }], deal: { suffixId: 7002, kind: "rest", units: 1 } });
    expect(plain).toMatchObject({ suffixId: 7001, hits: [], deal: null, lowest: { suffixId: 7001, unitPrice: 90_000 } });
    expect(await counts(ben)).toEqual([1, 1, 1]);
  });

  it("is nothing while the item is not listed or the market has no data", async () => {
    await snapshot(hour(0), [[BLADE, [100]]]);
    await watch(ada, BLADE, { target: 500 });
    await snapshot(hour(1), [[CLOTH, [100]]]);
    expect(await watches(ada)).toMatchObject([{ itemId: BLADE, hits: [], lowest: null }]);
    await pg.db.execute(sql`DELETE FROM auctions.api_snapshots`);
    expect(await watches(ada)).toMatchObject([{ itemId: BLADE, hits: [], lowest: null, snapshotId: null, dataAt: null }]);
    expect(await counts(ada)).toEqual([1, 0, 0]);
  });
});

describe("the heads up", () => {
  const listing = (...prices: number[]): Listing[] => [[BLADE, prices]];

  it("is new until its owner looks, and never twice for the same listing", async () => {
    await watch(ada, BLADE); // unknown yet
    await snapshot(hour(0), listing(90, 200));
    await watch(ada, BLADE, { target: 100 });
    expect(await counts(ada)).toEqual([1, 1, 1]);
    expect((await look(ada))[0]!.isNew).toBe(true);
    expect(await counts(ada)).toEqual([1, 1, 0]);
    expect((await look(ada))[0]!.isNew).toBe(false);

    // The same listing in every later snapshot of its two days.
    for (const n of [1, 24, 48]) {
      await snapshot(hour(n), listing(90, 200));
      expect(await counts(ada)).toEqual([1, 1, 0]);
    }
    // No auction lasts longer, so this one is another.
    await snapshot(hour(49), listing(90, 200));
    expect(await counts(ada)).toEqual([1, 1, 1]);
  });

  it("comes for a cheaper listing, not for a dearer one that may have been there all along", async () => {
    await snapshot(hour(0), listing(90, 95));
    await watch(ada, BLADE, { target: 100 });
    await look(ada);
    await snapshot(hour(1), listing(95));
    expect(await counts(ada)).toEqual([1, 1, 0]);
    await snapshot(hour(2), listing(80, 95));
    expect(await counts(ada)).toEqual([1, 1, 1]);
    await look(ada);
    // The one at 80 sells. The one at 95 has been shown twice by now.
    await snapshot(hour(3), listing(95));
    expect(await counts(ada)).toEqual([1, 1, 0]);
  });

  it("comes again once a look has shown the old listing to be gone", async () => {
    await snapshot(hour(0), listing(90));
    await watch(ada, BLADE, { target: 100 });
    await look(ada);
    await snapshot(hour(1), listing(500));
    await look(ada);
    await snapshot(hour(2), listing(90));
    expect(await counts(ada)).toEqual([1, 1, 1]);
  });

  it("stays quiet when a listing stops being a deal and becomes one again", async () => {
    // Hours at the normal price first: a bargain that fills most of the last day is the price.
    for (const n of [-5, -4, -3, -2]) await snapshot(hour(n), [[BLADE, others(100_000)]]);
    await snapshot(hour(0), [[BLADE, [20_000, ...others(100_000)]]]);
    await watch(ada, BLADE);
    await look(ada);
    await snapshot(hour(1), [[BLADE, [20_000, 30_000, 45_000]]]); // still there, no deal
    expect(await counts(ada)).toEqual([1, 0, 0]);
    await look(ada);
    await snapshot(hour(2), [[BLADE, [20_000, ...others(100_000)]]]);
    expect(await counts(ada)).toEqual([1, 1, 0]);
  });

  it("counts a watch once, and is new for each variant on its own", async () => {
    const other: Listing = [RING, [300, 301], 7002];
    await snapshot(hour(0), [[RING, [100], 7001], other]);
    await watch(ada, RING, { target: 400 });
    expect(await counts(ada)).toEqual([1, 1, 1]);
    await look(ada);
    await snapshot(hour(1), [[RING, [100], 7001], other, [RING, [350], 7003]]);
    expect(await counts(ada)).toEqual([1, 1, 1]);
    expect((await watches(ada))[0]!.hits).toEqual([
      { suffixId: 7001, suffixName: null, unitPrice: 100, isNew: false },
      { suffixId: 7002, suffixName: null, unitPrice: 300, isNew: false },
      { suffixId: 7003, suffixName: null, unitPrice: 350, isNew: true },
    ]);
  });

  it("covers what was shown and nothing that qualifies since: a watch added, a target raised", async () => {
    await snapshot(hour(0), [[BLADE, [90, 500]], [CLOTH, [300]], [RING, [100], 7001], [RING, [400], 7002]]);
    await watch(ada, BLADE, { target: 100 });
    await watch(ada, CLOTH, { target: 200 });
    await watch(ada, RING, { target: 100 });
    const shown = shownWatches(await watches(ada));
    // On another device, in the same hour's data.
    await watch(ada, CLOTH, { target: 300 });
    await watch(ada, RING, { target: 400 });
    await watch(ada, RING, { suffixId: 7002, target: 400 });
    const once = await markWatchesSeen(pg.db, { userId: ada, shown });
    const fresh = async () => (await watches(ada)).flatMap((w) => w.hits.filter((hit) => hit.isNew).map((hit) => [w.itemId, w.suffixId, hit.suffixId]));
    const left = [[CLOTH, null, 0], [RING, null, 7002], [RING, 7002, 7002]];
    expect(await fresh()).toEqual(left);
    // Saying it again changes nothing.
    expect(await markWatchesSeen(pg.db, { userId: ada, shown })).toBe(once);
    expect(once).toBe(2);
    expect(await fresh()).toEqual(left);
  });

  it("names new matches first and takes only the named ones, so that every one gets its turn", async () => {
    const variants = Array.from({ length: WATCH_LIMITS.named + 2 }, (_, i): Listing => [RING, [100 + i], 7001 + i]);
    await snapshot(hour(0), variants);
    await watch(ada, RING, { target: 1_000 });
    const [first] = await look(ada);
    expect(namedHits(first!).map((hit) => hit.suffixId)).toEqual(variants.slice(0, WATCH_LIMITS.named).map(([, , bonus]) => bonus));
    expect(await counts(ada)).toEqual([1, 1, 1]);
    const [second] = await look(ada);
    expect(namedHits(second!).slice(0, 3).map((hit) => [hit.suffixId, hit.isNew])).toEqual([[7011, true], [7012, true], [7001, false]]);
    expect(await counts(ada)).toEqual([1, 1, 0]);
  });

  it("said late, still counts for what was shown, and neither hides nor brings back anything else", async () => {
    await snapshot(hour(0), listing(90, 200));
    await watch(ada, BLADE, { target: 100 });
    const early = shownWatches(await watches(ada));
    await snapshot(hour(1), listing(90, 200));
    expect(await markWatchesSeen(pg.db, { userId: ada, shown: early })).toBe(1);
    expect(await counts(ada)).toEqual([1, 1, 0]);

    // A cheaper one came since. It is new, until it was shown as well; then an old page changes nothing.
    await snapshot(hour(2), listing(80, 90));
    await markWatchesSeen(pg.db, { userId: ada, shown: early });
    expect(await counts(ada)).toEqual([1, 1, 1]);
    await look(ada);
    expect(await markWatchesSeen(pg.db, { userId: ada, shown: early })).toBe(1);
    expect(await counts(ada)).toEqual([1, 1, 0]);
    // Both at once, in any order: the newest counts.
    await markWatchesSeen(pg.db, { userId: ada, shown: [...early, ...shownWatches(await watches(ada))] });
    expect((await pg.db.execute(sql`SELECT unit_price::int AS price FROM auctions.api_watch_seen`)).rows).toEqual([{ price: 80 }]);
  });

  it("said late about a listing that has gone since, leaves the next one new", async () => {
    await snapshot(hour(0), listing(90));
    await watch(ada, BLADE, { target: 100 });
    const early = shownWatches(await watches(ada));
    await snapshot(hour(1), listing(500));
    await snapshot(hour(2), listing(90));
    await markWatchesSeen(pg.db, { userId: ada, shown: early });
    expect(await counts(ada)).toEqual([1, 1, 1]);
  });

  it("takes no price the data did not hold", async () => {
    await snapshot(hour(0), listing(90));
    await watch(ada, BLADE, { target: 100 });
    const [shown] = shownWatches(await watches(ada));
    for (const wrong of [{ suffixId: 0, unitPrice: 9 }, { suffixId: 0, unitPrice: 900 }, { suffixId: 7001, unitPrice: 90 }]) {
      expect(await markWatchesSeen(pg.db, { userId: ada, shown: [{ ...shown!, hits: [wrong] }] })).toBe(0);
    }
    expect(await counts(ada)).toEqual([1, 1, 1]);
    expect(await markWatchesSeen(pg.db, { userId: ben, shown: [shown!] })).toBe(0);
    expect(await markWatchesSeen(pg.db, { userId: ada, shown: [shown!] })).toBe(1);
  });

  it("remembers prices no longer than Blizzard's data may be kept, and survives nonsense", async () => {
    await snapshot(hour(0), listing(90));
    await watch(ada, BLADE, { target: 100 });
    const [shown] = shownWatches(await watches(ada));
    const wrong = { suffixId: 0.5, unitPrice: -1 };
    await markWatchesSeen(pg.db, { userId: ada, shown: [{ ...shown!, snapshotId: 999_999 }, { ...shown!, watchId: "x" }, { ...shown!, hits: [wrong] }] });
    expect(await counts(ada)).toEqual([1, 1, 1]);
    await markWatchesSeen(pg.db, { userId: ada, shown: [shown!, shown!] });
    const row = (await pg.db.execute(sql`
      SELECT s.expires_at = b.expires_at AS same FROM auctions.api_watch_seen s CROSS JOIN auctions.api_snapshots b`)).rows;
    expect(row).toEqual([{ same: true }]);
    await pg.db.execute(sql`UPDATE auctions.api_watch_seen SET expires_at = fetched_at + interval '1 second'`);
    expect(await counts(ada)).toEqual([1, 1, 1]);
    await purgeExpiredApiData(pg.db);
    expect((await pg.db.execute(sql`SELECT count(*)::int AS n FROM auctions.api_watch_seen`)).rows).toEqual([{ n: 0 }]);
    expect((await watches(ada)).length).toBe(1);
  });
});
