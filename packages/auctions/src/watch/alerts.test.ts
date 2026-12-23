import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { runAlerts, saveDevice, saveSettings, type AlertRun } from "@wow/alerts";
import { startTestPostgres, type TestPostgres } from "@wow/db/testing";
import { startFakePush, type FakePush } from "@wow/fake-push";
import { ensureMarket } from "../feed/store.js";
import { purgeExpiredApiData } from "../queries.js";
import { writeListings, type Listing } from "../testing/listings.js";
import { ALERT_ON_USUAL_PRICE_DEALS, watchlistAlerts } from "./alerts.js";
import { countWatches, listWatches, markWatchesSeen, removeWatch, saveWatch, shownWatches } from "./watchlist.js";

// The watchlist's alerts end to end: listings go in as the feed writes them,
// and what comes out is what a phone would decrypt.

const HOUR = 60 * 60 * 1000;
const BLADE = 900_001;
const CLOTH = 900_002;
const RING = 900_003;
/** Three days back at a full hour, so that every hour of the story is in the past. */
const START = Math.floor(Date.now() / HOUR) * HOUR - 72 * HOUR;

let pg: TestPostgres;
let push: FakePush;
let marketId: number;
let ada: string;
let ben: string;
let endpoints: Map<string, string>;

const hour = (n: number) => new Date(START + n * HOUR);
/** An item at a price with four more that agree, so that one far below them is a deal. */
const others = (price: number) => [0, 1, 2, 3, 4].map((n) => price + n * 100);

/** The hour's data comes in, and the sender looks at it ten minutes later. */
async function at(n: number, listings: Listing[], over: Partial<AlertRun> = {}): Promise<string[]> {
  await writeListings(pg.db, { at: hour(n), listings });
  return look(n, over);
}
async function look(n: number, over: Partial<AlertRun> = {}, minutes = 10): Promise<string[]> {
  push.messages.length = 0;
  await runAlerts({
    db: pg.db,
    secret: "a-test-only-secret-of-thirty-two-chars",
    contact: "https://wowforever.example.test",
    source: watchlistAlerts,
    checkAccess: async () => "ok",
    log: () => {},
    request: push.request,
    timeoutMs: 300,
    retryAfterMs: 1,
    now: () => new Date(hour(n).getTime() + minutes * 60_000),
    ...over,
  });
  return push.messages.map((m) => (m.body as { title: string }).title);
}
const bodies = () => push.messages.map((m) => m.body as { title: string; body: string; url: string });

const watch = (userId: string, itemId: number, over: { suffixId?: number | null; target?: number | null } = {}) =>
  saveWatch(pg.db, { userId, marketId, itemId, suffixId: over.suffixId ?? null, target: over.target ?? null });

async function person(name: string): Promise<string> {
  const id = String((await pg.db.execute(sql`INSERT INTO users (email, display_name) VALUES (${`${name}@example.test`}, ${name}) RETURNING id`)).rows[0]!.id);
  const { endpoint, keys } = await push.subscribe();
  await saveDevice(pg.db, { userId: id, subscription: { endpoint, ...keys }, label: "Chrome on Android" });
  await saveSettings(pg.db, id, { timeZone: "UTC", quietFrom: 0, quietTo: 0, dailyLimit: 20 });
  endpoints.set(id, endpoint);
  return id;
}

beforeAll(async () => {
  pg = await startTestPostgres();
  push = await startFakePush();
  marketId = await ensureMarket(pg.db, { slug: "us-normal-alliance", region: "us", ruleset: "normal", rulesetId: 2, faction: "alliance", houseId: 4001 });
  await pg.db.execute(sql`INSERT INTO auctions.items (id, name, quality) VALUES (${BLADE}, 'Made-up Blade', 3), (${CLOTH}, 'Made-up Cloth', 1), (${RING}, 'Made-up Ring', 2)`);
  await pg.db.execute(sql`INSERT INTO auctions.game_suffixes (suffix_id, name) VALUES (7001, 'of the Test')`);
});
afterAll(async () => {
  await push?.stop();
  await pg?.stop();
});
beforeEach(async () => {
  await pg.db.execute(sql`TRUNCATE users, auctions.api_snapshots CASCADE`);
  endpoints = new Map();
  push.answer(201);
  ada = await person("ada");
  ben = await person("ben");
  // Every item has been seen, so it can be watched.
  await writeListings(pg.db, { at: hour(0), listings: [[BLADE, others(100_000)], [CLOTH, others(50_000)], [RING, others(70_000), 7001], [RING, others(70_000), 7002]] });
});

describe("what a message says", () => {
  it("names the item, the price, how many, why and whose data it is, and opens the item", async () => {
    await watch(ada, BLADE, { target: 25_000 });
    expect(await at(1, [[BLADE, [20_000, 24_000, ...others(100_000)]]])).toEqual(["Made-up Blade: 2g"]);
    const clock = hour(1).toISOString().slice(11, 16);
    expect(bodies()).toEqual([
      expect.objectContaining({ body: `2 for 4g 40s. Your price: 2g 50s or less.\nAsking price from Blizzard, ${clock}.`, url: `/auctions/items/${BLADE}?m=us-normal-alliance` }),
    ]);
  });

  it("names the variant, and says what a deal is measured against", async () => {
    await watch(ada, RING);
    expect(await at(1, [[RING, [10_000, ...others(70_000)], 7001]])).toEqual(["Made-up Ring of the Test: 1g"]);
    expect(bodies()[0]).toMatchObject({ url: `/auctions/items/${RING}?m=us-normal-alliance&s=7001` });
    expect(bodies()[0]!.body).toMatch(/^1 for 1g\. Others ask 7g or more\./);
  });

  it("is one for several items, a person's own prices first, and opens the watchlist", async () => {
    await watch(ada, BLADE);
    await watch(ada, CLOTH, { target: 50_000 });
    await watch(ada, RING, { target: 60_000 });
    await watch(ada, RING, { suffixId: 7001, target: 60_000 }); // the same listing again
    expect(await at(1, [[BLADE, [20_000, ...others(100_000)]], [CLOTH, others(50_000)], [RING, [60_000], 7001]])).toEqual(["3 watched items to buy now"]);
    const [message] = bodies();
    expect(message!.body.split("\n").slice(0, 3)).toEqual(["Made-up Cloth: 5g (1 listed)", "Made-up Ring of the Test: 6g (1 listed)", "Made-up Blade: 2g (1 listed)"]);
    expect(message!.url).toBe("/auctions/watchlist");
  });

  it("holds nothing about other people, and goes to nobody else", async () => {
    await watch(ada, BLADE, { target: 25_000 });
    await watch(ben, CLOTH, { target: 25_000 });
    await at(1, [[BLADE, [20_000]], [CLOTH, [20_000]]]);
    const byEndpoint = new Map(push.messages.map((m) => [m.endpoint, JSON.stringify(m.body)]));
    expect([...byEndpoint.keys()].sort()).toEqual([...endpoints.values()].sort());
    expect(byEndpoint.get(endpoints.get(ada)!)).toMatch(/Blade/);
    expect(byEndpoint.get(endpoints.get(ada)!)).not.toMatch(/Cloth|ben|ada|@/);
    expect(byEndpoint.get(endpoints.get(ben)!)).not.toMatch(/Blade|ada/);
  });
});

describe("never twice for the same listing", () => {
  it("in any later hour of its two days, and again for one that must be another", async () => {
    await watch(ada, BLADE, { target: 25_000 });
    const listed: Listing[] = [[BLADE, [20_000, 100_000]]];
    expect(await at(1, listed)).toHaveLength(1);
    expect(await look(1, {}, 40)).toEqual([]);
    for (const n of [2, 25, 49]) expect(await at(n, listed), `hour ${n}`).toEqual([]);
    expect(await at(50, listed)).toHaveLength(1);
  });

  it("speaks again when the first one is gone and another comes, even at a higher price", async () => {
    await watch(ada, BLADE, { target: 25_000 });
    expect(await at(1, [[BLADE, [20_000]]])).toHaveLength(1);
    expect(await at(2, [[BLADE, [100_000]]])).toEqual([]);
    expect(await at(3, [[BLADE, [24_000]]])).toEqual(["Made-up Blade: 2g 40s"]);
  });

  it("does not follow sellers undercutting each other by coppers, but does tell of a price 10% lower", async () => {
    await watch(ada, CLOTH, { target: 1_000 });
    expect(await at(1, [[CLOTH, [1_000, 1_000]]])).toHaveLength(1);
    expect(await at(2, [[CLOTH, [990, 1_000, 1_000]]])).toEqual([]);
    expect(await at(3, [[CLOTH, [900, 990, 1_000]]])).toEqual([]);
    expect(await at(4, [[CLOTH, [890, 900, 990]]])).toEqual(["Made-up Cloth: 8s 90c"]);
    expect(await at(5, [[CLOTH, [890, 900, 990]]])).toEqual([]);
  });

  it("stays quiet about what the person has just looked at on the site", async () => {
    await watch(ada, BLADE, { target: 25_000 });
    await writeListings(pg.db, { at: hour(1), listings: [[BLADE, [20_000]]] });
    await markWatchesSeen(pg.db, { userId: ada, shown: shownWatches(await listWatches(pg.db, { userId: ada })) });
    expect(await look(1)).toEqual([]);
    expect(await at(2, [[BLADE, [20_000]]])).toEqual([]);
    // That one sold. The site and the phone both take the next for a new one.
    expect(await at(3, [[BLADE, [100_000]]])).toEqual([]);
    await writeListings(pg.db, { at: hour(4), listings: [[BLADE, [20_000]]] });
    expect((await countWatches(pg.db, ada)).fresh).toBe(1);
    expect(await look(4)).toHaveLength(1);
    // The alert is no look: the star stays until the person opens the list.
    expect((await countWatches(pg.db, ada)).fresh).toBe(1);
  });

  it("is quiet about what an agent told an hour ago, and speaks of what nobody was shown", async () => {
    await watch(ada, BLADE, { target: 25_000 });
    await watch(ada, CLOTH, { target: 5_000 });
    await writeListings(pg.db, { at: hour(1), listings: [[BLADE, [20_000]], [CLOTH, [9_000]]] });
    const told = shownWatches(await listWatches(pg.db, { userId: ada }));
    await watch(ada, CLOTH, { target: 9_000 }); // now it qualifies, in the same data
    await writeListings(pg.db, { at: hour(2), listings: [[BLADE, [20_000]], [CLOTH, [9_000]]] });
    await markWatchesSeen(pg.db, { userId: ada, shown: told });
    expect(await look(2)).toEqual(["Made-up Cloth: 90s"]);
    // The blade sells, and another comes at its price. An agent that only now says what it told at first hides neither.
    await writeListings(pg.db, { at: hour(3), listings: [[BLADE, [100_000]]] });
    await writeListings(pg.db, { at: hour(4), listings: [[BLADE, [20_000]]] });
    await markWatchesSeen(pg.db, { userId: ada, shown: told });
    expect(await look(4)).toEqual(["Made-up Blade: 2g"]);
    // And saying it once more repeats nothing.
    await markWatchesSeen(pg.db, { userId: ada, shown: told });
    expect(await look(4, {}, 40)).toEqual([]);
    expect(await at(5, [[BLADE, [20_000]]])).toEqual([]);
  });

  it("tells later what no device could be told", async () => {
    await watch(ada, BLADE, { target: 25_000 });
    push.answer(500);
    expect(await at(1, [[BLADE, [20_000]]])).toEqual([]);
    expect((await pg.db.execute(sql`SELECT count(*)::int AS n FROM auctions.api_watch_alerted`)).rows).toEqual([{ n: 0 }]);
    push.answer(201);
    await pg.db.execute(sql`UPDATE alert_devices SET failing_since = NULL, last_failed_at = NULL`);
    expect(await at(2, [[BLADE, [20_000]]])).toHaveLength(1);
  });
});

describe("what is worth a message", () => {
  it("is not yet a deal that rests on a usual price, though the page shows it", async () => {
    expect(ALERT_ON_USUAL_PRICE_DEALS).toBe(false);
    for (let day = 1; day <= 8; day++) await writeListings(pg.db, { at: new Date(START - day * 24 * HOUR), listings: [[BLADE, others(100_000)]], deals: false });
    await watch(ada, BLADE);
    await watch(ben, BLADE, { target: 25_000 });
    expect(await at(1, [[BLADE, [20_000, ...others(100_000)]]])).toHaveLength(1);
    expect(push.messages[0]!.endpoint).toBe(endpoints.get(ben));
    expect((await listWatches(pg.db, { userId: ada }))[0]).toMatchObject({ isNew: true, deal: { kind: "usual" } });
  });

  it("waits until the deals have followed the prices, and is not hours old", async () => {
    await watch(ada, BLADE, { target: 25_000 });
    await writeListings(pg.db, { at: hour(1), listings: [[BLADE, [20_000]]] });
    expect(await look(1, {}, 1)).toEqual([]);
    expect(await look(4, {}, 1)).toEqual([]);
    expect(await look(1, {}, 3)).toHaveLength(1);
  });

  it("is nothing once the watch is gone", async () => {
    const saved = await watch(ada, BLADE, { target: 25_000 });
    if (saved.status === "saved") await removeWatch(pg.db, { userId: ada, id: saved.id });
    expect(await at(1, [[BLADE, [20_000]]])).toEqual([]);
  });
});

it("remembers Blizzard's prices no longer than they may be kept", async () => {
  await watch(ada, BLADE, { target: 25_000 });
  await at(1, [[BLADE, [20_000]]]);
  const kept = await pg.db.execute(sql`
    SELECT a.expires_at = b.expires_at AS same FROM auctions.api_watch_alerted a JOIN auctions.api_snapshots b ON b.fetched_at = a.fetched_at`);
  expect(kept.rows).toEqual([{ same: true }]);
  await pg.db.execute(sql`UPDATE auctions.api_watch_alerted SET expires_at = fetched_at + interval '1 second'`);
  await purgeExpiredApiData(pg.db);
  expect((await pg.db.execute(sql`SELECT count(*)::int AS n FROM auctions.api_watch_alerted`)).rows).toEqual([{ n: 0 }]);
});
