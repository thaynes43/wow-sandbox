import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { startTestPostgres, type TestPostgres } from "@wow/db/testing";
import { getLatestPriceLevels } from "../price-levels.js";
import { findItemDetails, getItemDetails } from "../item-details.js";
import { purgeExpiredApiData } from "../queries.js";
import { itemRecord } from "../testing/item-record.js";
import { createBlizzardClient, TOKEN_URL } from "./blizzard.js";
import { parseHouses } from "./config.js";
import { LOOKUP_WINDOW_MS, runFeed, type Log } from "./run.js";
import { ensureMarket, PRICE_RETENTION_MS, writeSnapshot } from "./store.js";

// The feed against embedded Postgres and a fake Blizzard. Every listing, id,
// name and price here is made up. These tests carry the story's acceptance:
// API rows expire within 30 days and never reach permanent history, and a
// failed, partial or implausibly small fetch leaves the last good data.

const HOUSE = 4001;
const MARKET = parseHouses(`us-normal-alliance=${HOUSE}`);
const DAY = 24 * 60 * 60 * 1000;

interface FakeState {
  houseName: string;
  auctions: unknown[] | undefined;
  commodities: unknown[];
  lastModified: string;
  commoditiesLastModified?: string;
  tokenStatus: number;
  houseStatus: number;
  truncate: boolean;
  /** A name, or a whole made-up record; ids not here answer 404. */
  items: Record<number, string | Record<string, unknown>>;
  /** Item ids that answer with this status instead. */
  itemErrors: Record<number, number>;
  requests: { path: string; ifModifiedSince: string | null; auth: string | null }[];
}

function freshState(): FakeState {
  return {
    houseName: "Alliance Auction House",
    auctions: makeAuctions(3000),
    commodities: makeCommodities(1200),
    lastModified: "Tue, 22 Dec 2026 10:15:00 GMT",
    tokenStatus: 200,
    houseStatus: 200,
    truncate: false,
    items: { 900001: "Made-up Blade", 900500: "Made-up Cloth" },
    itemErrors: {},
    requests: [],
  };
}

function makeAuctions(n: number, priceBase = 1000): unknown[] {
  return Array.from({ length: n }, (_, i) => ({
    id: 10_000 + i,
    item: { id: 900001 + (i % 50), ...(i % 7 === 0 ? { bonus_lists: [7000 + (i % 3)] } : {}) },
    buyout: priceBase + i,
    quantity: 1,
    time_left: "LONG",
  }));
}

function makeCommodities(n: number): unknown[] {
  return Array.from({ length: n }, (_, i) => ({
    id: 50_000 + i,
    item: { id: 900500 + (i % 20) },
    quantity: 1 + (i % 20),
    unit_price: 25 + (i % 9),
    time_left: "LONG",
  }));
}

function fakeFetch(state: FakeState): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    if (url.href === TOKEN_URL) {
      state.requests.push({ path: "token", ifModifiedSince: null, auth: headers.get("authorization") });
      return state.tokenStatus === 200
        ? Response.json({ access_token: "fake-token", token_type: "bearer", expires_in: 86399 })
        : new Response("{}", { status: state.tokenStatus });
    }
    const ims = headers.get("if-modified-since");
    state.requests.push({ path: url.pathname, ifModifiedSince: ims, auth: headers.get("authorization") });
    const item = /^\/data\/wow\/item\/(\d+)$/.exec(url.pathname);
    if (item) {
      const id = Number(item[1]);
      if (state.itemErrors[id]) return new Response("", { status: state.itemErrors[id] });
      const known = state.items[id];
      if (known === undefined) return new Response("", { status: 404 });
      return Response.json(typeof known === "string" ? { id, name: known, quality: { type: "COMMON" } } : known);
    }
    const isCommodities = url.pathname.endsWith("/commodities");
    const lm = isCommodities ? (state.commoditiesLastModified ?? state.lastModified) : state.lastModified;
    if (ims && new Date(ims).getTime() >= new Date(lm).getTime()) {
      return new Response(null, { status: 304, headers: { "last-modified": lm } });
    }
    if (url.pathname !== `/data/wow/ruleset/2/auctions/${HOUSE}` && url.pathname !== `/data/wow/ruleset/2/auctions/${HOUSE}/commodities`) {
      return new Response("", { status: 404 });
    }
    if (!isCommodities && state.houseStatus !== 200) return new Response("", { status: state.houseStatus });
    const body = isCommodities
      ? { auctions: state.commodities }
      : { id: HOUSE, name: state.houseName, ...(state.auctions ? { auctions: state.auctions } : {}) };
    let text = JSON.stringify(body);
    if (state.truncate && !isCommodities) text = text.slice(0, Math.floor(text.length / 2));
    return new Response(text, { status: 200, headers: { "content-type": "application/json", "last-modified": lm } });
  }) as typeof fetch;
}

let pg: TestPostgres;
let state: FakeState;
let events: { event: string; fields: Record<string, unknown> }[];
const log: Log = (event, fields = {}) => events.push({ event, fields });

async function run(
  overrides: Partial<{ minListings: number; minRatio: number; ratioGraceHours: number; nameBudget: number }> = {},
  options: { wantedItems?: number[]; vendorSells?: Map<number, number>; now?: () => Date } = {},
) {
  const client = createBlizzardClient({ clientId: "id", clientSecret: "secret", fetch: fakeFetch(state) });
  return runFeed({
    db: pg.db,
    client,
    log,
    config: { markets: MARKET, minListings: 1000, minRatio: 0.5, ratioGraceHours: 3, nameBudget: 0, namePauseMs: 0, ...overrides },
    ...options,
  });
}

/** The item ids asked for since the last reset, in order. */
const askedItems = () => state.requests.flatMap((r) => (r.path.startsWith("/data/wow/item/") ? [Number(r.path.split("/").at(-1))] : []));

async function count(table: string): Promise<number> {
  const result = await pg.db.execute(sql.raw(`SELECT count(*)::int AS n FROM auctions.${table}`));
  return Number(result.rows[0]!.n);
}

async function snapshots(): Promise<{ id: number; fetched: Date; expires: Date; auctions: number }[]> {
  const result = await pg.db.execute(sql`
    SELECT id, fetched_at, expires_at, auction_count FROM auctions.api_snapshots ORDER BY id`);
  return result.rows.map((r) => ({
    id: Number(r.id),
    fetched: new Date(r.fetched_at as string),
    expires: new Date(r.expires_at as string),
    auctions: Number(r.auction_count),
  }));
}

beforeAll(async () => {
  pg = await startTestPostgres();
});

afterAll(async () => {
  await pg?.stop();
});

beforeEach(async () => {
  await pg.db.execute(sql`TRUNCATE auctions.api_snapshots, auctions.api_item_prices, auctions.api_price_levels, auctions.api_item_names CASCADE`);
  state = freshState();
  events = [];
});

describe("a good run", () => {
  it("stores one snapshot that expires within 30 days, and nothing in permanent history", async () => {
    const result = await run();
    expect(result.ok).toBe(true);
    const [snap] = await snapshots();
    expect(snap!.auctions).toBe(3000);
    const life = snap!.expires.getTime() - snap!.fetched.getTime();
    expect(life).toBe(29 * DAY + 12 * 3_600_000);
    expect(life).toBeLessThanOrEqual(30 * DAY);
    expect(life).toBeGreaterThan(28 * DAY);
    const prices = await pg.db.execute(sql`
      SELECT count(*)::int AS n, bool_and(expires_at = ${snap!.expires}) AS same_expiry,
             bool_and(expires_at <= fetched_at + interval '30 days') AS within
        FROM auctions.api_item_prices`);
    expect(prices.rows[0]).toMatchObject({ same_expiry: true, within: true });
    expect(Number(prices.rows[0]!.n)).toBeGreaterThan(50);

    for (const table of ["scans", "scan_item_summaries", "items", "item_variants", "scan_price_levels"]) {
      expect(await count(table), table).toBe(0);
    }
    // Blizzard's Last-Modified is the data's time.
    const meta = await pg.db.execute(sql`SELECT house_id, auctions_modified_at, commodity_count FROM auctions.api_snapshots`);
    expect(meta.rows[0]).toMatchObject({ house_id: HOUSE, commodity_count: 1200 });
    expect(new Date(meta.rows[0]!.auctions_modified_at as string).toUTCString()).toBe(state.lastModified);
    // The key went only to the token endpoint, the token only to the API.
    expect(state.requests[0]).toMatchObject({ path: "token" });
    expect(state.requests[0]!.auth).toMatch(/^Basic /);
    expect(state.requests.slice(1).every((r) => r.auth === "Bearer fake-token")).toBe(true);
    // Nothing secret in the log.
    expect(JSON.stringify(events)).not.toMatch(/fake-token|secret|Basic /);
  });

  it("skips the write when Blizzard says nothing changed", async () => {
    await run();
    const result = await run();
    expect(result.outcomes[0]!.status).toBe("unchanged");
    expect((await snapshots()).length).toBe(1);
    const conditional = state.requests.filter((r) => r.ifModifiedSince);
    expect(conditional.map((r) => r.path)).toEqual([
      `/data/wow/ruleset/2/auctions/${HOUSE}`,
      `/data/wow/ruleset/2/auctions/${HOUSE}/commodities`,
    ]);
  });

  it("fetches both lists again when only one changed", async () => {
    await run();
    state.commoditiesLastModified = "Tue, 22 Dec 2026 11:15:00 GMT";
    const result = await run();
    expect(result.outcomes[0]!.status).toBe("written");
    expect((await snapshots()).length).toBe(2);
  });

  it("leaves out auctions with more than one bonus id, counts them and logs them", async () => {
    state.auctions = [...makeAuctions(3000), { id: 1, item: { id: 900001, bonus_lists: [7001, 7002] }, buyout: 5, quantity: 1 }];
    await run();
    const meta = await pg.db.execute(sql`SELECT skipped_count FROM auctions.api_snapshots`);
    expect(meta.rows[0]!.skipped_count).toBe(1);
    expect(events.find((e) => e.event === "feed.multi_bonus")?.fields.skipped).toBe(1);
  });
});

describe("a bad run leaves the last good data in place and fails", () => {
  async function goodThenBad(spoil: () => void, overrides = {}) {
    expect((await run()).ok).toBe(true);
    const before = await snapshots();
    const levelsBefore = await count("api_price_levels");
    state.lastModified = "Tue, 22 Dec 2026 11:15:00 GMT";
    spoil();
    const result = await run(overrides);
    expect(result.ok).toBe(false);
    expect(result.outcomes[0]!.status).toBe("failed");
    expect(await snapshots()).toEqual(before);
    expect(await count("api_price_levels")).toBe(levelsBefore);
    expect(events.some((e) => e.event === "feed.failed" && e.fields.keptPrevious === true)).toBe(true);
    return result.outcomes[0]!.error!;
  }

  it("on a server error", async () => {
    expect(await goodThenBad(() => (state.houseStatus = 503))).toMatch(/503/);
  });

  it("on a cut-off response", async () => {
    expect(await goodThenBad(() => (state.truncate = true))).toMatch(/not complete JSON/);
  });

  it("on an implausibly small response", async () => {
    expect(await goodThenBad(() => (state.auctions = makeAuctions(1200)))).toMatch(/only 1200 auctions against 3000/);
  });

  it("on an empty commodities list, even beside a full auctions list", async () => {
    expect(await goodThenBad(() => (state.commodities = []))).toMatch(/only 0 commodities/);
  });

  it("when many auctions carry more than one bonus id", async () => {
    const multi = Array.from({ length: 40 }, (_, i) => ({ id: 90_000 + i, item: { id: 900001, bonus_lists: [7001, 7002] }, buyout: 5, quantity: 1 }));
    expect(await goodThenBad(() => (state.auctions = [...makeAuctions(3000), ...multi]))).toMatch(/40 of 3040 auctions carry more than one bonus id/);
  });

  it("on a response with many malformed listings", async () => {
    expect(await goodThenBad(() => (state.auctions = [...makeAuctions(3000), ...Array.from({ length: 60 }, () => ({ item: {} }))]))).toMatch(
      /malformed/,
    );
  });

  it("on a house of the wrong faction or with no auctions list", async () => {
    expect(await goodThenBad(() => (state.houseName = "Horde Auction House"))).toMatch(/but the market is alliance/);
    events = [];
    state.houseName = "Alliance Auction House";
    state.auctions = undefined;
    state.lastModified = "Tue, 22 Dec 2026 12:15:00 GMT";
    const result = await run();
    expect(result.outcomes[0]!.error).toMatch(/no auctions list/);
  });

  it("when Blizzard refuses the key", async () => {
    expect(await goodThenBad(() => (state.tokenStatus = 401))).toMatch(/refused the key/);
  });

  it("refuses a first response below the minimum size", async () => {
    state.auctions = makeAuctions(10);
    state.commodities = makeCommodities(10);
    const result = await run();
    expect(result.ok).toBe(false);
    expect(await snapshots()).toEqual([]);
  });
});

describe("a real, lasting drop", () => {
  const at = (hour: number) => `Tue, 22 Dec 2026 ${String(hour).padStart(2, "0")}:15:00 GMT`;

  it("refuses one bad small response, and the next normal update replaces nothing but itself", async () => {
    state.lastModified = at(10);
    await run();
    state.lastModified = at(11);
    state.auctions = makeAuctions(1200);
    expect((await run()).ok).toBe(false);
    state.lastModified = at(12);
    state.auctions = makeAuctions(2900);
    expect((await run()).ok).toBe(true);
    expect((await snapshots()).map((s) => s.auctions)).toEqual([3000, 2900]);
    expect(events.some((e) => e.event === "feed.ratio_override")).toBe(false);
  });

  it("is accepted once the last good data is FEED_RATIO_GRACE_HOURS old in Blizzard's time, and the log says so", async () => {
    state.lastModified = at(10);
    await run();
    state.auctions = makeAuctions(1200);
    for (const hour of [11, 12]) {
      state.lastModified = at(hour);
      const result = await run();
      expect(result.ok, `${hour}:15`).toBe(false);
      expect(result.outcomes[0]!.error).toMatch(/only 1200 auctions against 3000 last time/);
    }
    expect((await snapshots()).map((s) => s.auctions)).toEqual([3000]);

    state.lastModified = at(13);
    events = [];
    expect((await run()).ok).toBe(true);
    expect((await snapshots()).map((s) => s.auctions)).toEqual([3000, 1200]);
    const override = events.find((e) => e.event === "feed.ratio_override")!;
    expect(override.fields).toMatchObject({ auctions: 1200, previousAuctions: 3000, hoursApart: 3 });

    // The lower count is now the baseline: the next update is checked against it, quietly.
    state.lastModified = at(14);
    state.auctions = makeAuctions(1100);
    events = [];
    expect((await run()).ok).toBe(true);
    expect(events.some((e) => e.event === "feed.ratio_override")).toBe(false);
  });

  it("never lets the way out pass a response below the absolute minimum", async () => {
    state.lastModified = at(10);
    await run();
    state.lastModified = at(20);
    state.auctions = makeAuctions(10);
    const result = await run();
    expect(result.outcomes[0]!.error).toMatch(/only 10 auctions, fewer than the minimum/);
    expect((await snapshots()).map((s) => s.auctions)).toEqual([3000]);
  });

  it("measures the endpoint that dropped, so a stuck header on the other cannot hold a real drop back", async () => {
    state.lastModified = at(10);
    state.commoditiesLastModified = at(10); // never moves again
    await run();
    state.auctions = makeAuctions(1200);
    for (const hour of [11, 12]) {
      state.lastModified = at(hour);
      expect((await run()).ok, `${hour}:15`).toBe(false);
    }
    state.lastModified = at(13);
    events = [];
    expect((await run()).ok).toBe(true);
    expect(events.find((e) => e.event === "feed.ratio_override")?.fields).toMatchObject({ endpoints: ["auctions"], hoursApart: 3 });
  });

  it("does not trust a Last-Modified ahead of the clock: no way out, and no stalled If-Modified-Since", async () => {
    const hourAgo = new Date(Date.now() - 3_600_000);
    const future = new Date(Date.now() + 2 * 365 * 24 * 3_600_000);
    state.lastModified = hourAgo.toUTCString();
    await run();

    // A bad response claiming to be from two years ahead is still compared with the last good data.
    state.lastModified = future.toUTCString();
    state.auctions = makeAuctions(1200);
    const bad = await run();
    expect(bad.outcomes[0]!.error).toMatch(/only 1200 auctions against 3000/);
    expect(events.some((e) => e.event === "feed.bad_last_modified")).toBe(true);

    // A normal response with that header is kept, but the header is not stored,
    // so the next run asks without If-Modified-Since instead of getting 304 for years.
    state.auctions = makeAuctions(3000);
    expect((await run()).ok).toBe(true);
    const meta = await pg.db.execute(sql`SELECT auctions_modified_at FROM auctions.api_snapshots ORDER BY id DESC LIMIT 1`);
    expect(meta.rows[0]!.auctions_modified_at).toBeNull();
    state.requests = [];
    await run();
    const houseAsk = state.requests.find((r) => r.path === `/data/wow/ruleset/2/auctions/${HOUSE}`)!;
    expect(houseAsk.ifModifiedSince).toBeNull();
  });

  it("waits longer when the grace period is longer", async () => {
    state.lastModified = at(10);
    await run();
    state.lastModified = at(13);
    state.auctions = makeAuctions(1200);
    expect((await run({ ratioGraceHours: 6 })).ok).toBe(false);
    state.lastModified = at(16);
    expect((await run({ ratioGraceHours: 6 })).ok).toBe(true);
  });
});

describe("deals", () => {
  /** A blade at 2g beside dozens at about 10g. */
  const bargain = () => {
    state.auctions = [...makeAuctions(3000, 100_000), { id: 1, item: { id: 900001 }, buyout: 20_000, quantity: 1 }];
  };
  const found = async () => (await pg.db.execute(sql`SELECT item_id, suffix_id, kind, units::int AS units FROM auctions.live_api_deals`)).rows;

  it("are found after each snapshot", async () => {
    bargain();
    await run();
    expect(await found()).toEqual([{ item_id: 900001, suffix_id: 0, kind: "rest", units: 1 }]);
    expect(events.find((e) => e.event === "feed.deals")?.fields).toMatchObject({ rest: 1, usual: 0, vendor: 0 });
  });

  it("are none where vendors sell the item for little more", async () => {
    bargain();
    await run({}, { vendorSells: new Map([[900001, 30_000]]) });
    expect(await found()).toEqual([]);
  });

  it("may fail without costing the prices, and the run says so", async () => {
    await pg.db.execute(sql`ALTER TABLE auctions.api_deals RENAME TO api_deals_away`);
    try {
      const { ok, outcomes } = await run();
      expect(ok).toBe(false);
      expect(outcomes[0]).toMatchObject({ status: "written", withoutDeals: true });
      expect(events.some((e) => e.event === "feed.deals_failed")).toBe(true);
      expect((await pg.db.execute(sql`SELECT count(*)::int AS n FROM auctions.live_api_snapshots`)).rows).toEqual([{ n: 1 }]);
    } finally {
      await pg.db.execute(sql`ALTER TABLE auctions.api_deals_away RENAME TO api_deals`);
    }
  });
});

describe("price levels", () => {
  it("keeps levels for the newest snapshot only, replaced in the same write, without bid-only listings", async () => {
    state.auctions = [
      ...makeAuctions(3000),
      { id: 1, item: { id: 900001 }, buyout: 777, quantity: 1 },
      { id: 2, item: { id: 900001 }, buyout: 777, quantity: 1 },
      { id: 3, item: { id: 900001 }, bid: 5, quantity: 1 },
    ];
    await run();
    const first = (await snapshots())[0]!.id;
    const marketId = Number((await pg.db.execute(sql`SELECT id FROM auctions.markets`)).rows[0]!.id);

    const [blade] = await getLatestPriceLevels(pg.db, { marketId, itemIds: [900001] });
    expect(blade!.source).toBe("blizzard");
    expect(blade!.asOf.toUTCString()).toBe(state.lastModified);
    expect(blade!.levels[0]).toEqual({ unitPrice: 777, quantity: 2 });
    const prices = blade!.levels.map((l) => l.unitPrice);
    expect([...prices].sort((a, b) => a - b)).toEqual(prices);

    const [cloth] = await getLatestPriceLevels(pg.db, { marketId, itemIds: [900500] });
    const summary = await pg.db.execute(sql`
      SELECT quantity, min_unit_buyout FROM auctions.live_api_item_prices WHERE item_id = 900500 AND suffix_id = 0`);
    expect(cloth!.levels.reduce((sum, l) => sum + l.quantity, 0)).toBe(Number(summary.rows[0]!.quantity));
    expect(cloth!.levels[0]!.unitPrice).toBe(Number(summary.rows[0]!.min_unit_buyout));

    state.lastModified = "Tue, 22 Dec 2026 11:15:00 GMT";
    await run();
    const holders = await pg.db.execute(sql`SELECT DISTINCT snapshot_id FROM auctions.api_price_levels`);
    expect(holders.rows.map((r) => Number(r.snapshot_id))).not.toContain(first);
    expect(holders.rows).toHaveLength(1);
  });

  it("caps item ids, skips bad ones, and leaves out items with nothing listed", async () => {
    await run();
    const marketId = Number((await pg.db.execute(sql`SELECT id FROM auctions.markets`)).rows[0]!.id);
    const many = Array.from({ length: 2000 }, (_, i) => 900000 + i);
    const result = await getLatestPriceLevels(pg.db, { marketId, itemIds: [-1, 0, 1.5, ...many] });
    // 900001..900050 and 900500..900519 are listed; the cap keeps ids up to 900499.
    expect(new Set(result.map((r) => r.itemId)).size).toBe(50);
    expect(await getLatestPriceLevels(pg.db, { marketId, itemIds: [123] })).toEqual([]);
    expect(await getLatestPriceLevels(pg.db, { marketId, itemIds: [] })).toEqual([]);
  });

  it("are hidden and purged just past 708 hours, while levels just inside remain live", async () => {
    const marketId = Number(
      (await pg.db.execute(sql`INSERT INTO auctions.markets (region, ruleset, faction) VALUES ('us', 'pvp', 'horde')
                               ON CONFLICT (region, ruleset, faction) DO UPDATE SET region = 'us' RETURNING id`)).rows[0]!.id,
    );
    await pg.db.execute(sql`
      WITH snapshots AS (
        INSERT INTO auctions.api_snapshots (market_id, fetched_at, expires_at)
        SELECT ${marketId}, now() - age, now() - age + interval '29 days 12 hours'
          FROM (VALUES (interval '29 days 12 hours 1 minute'), (interval '29 days 11 hours 59 minutes')) ages(age)
        RETURNING id, market_id, fetched_at, expires_at
      )
      INSERT INTO auctions.api_price_levels (snapshot_id, market_id, fetched_at, expires_at, item_id, suffix_id, unit_price, quantity)
      SELECT id, market_id, fetched_at, expires_at,
             CASE WHEN expires_at <= now() THEN 900001 ELSE 900002 END, 0, 100, 3 FROM snapshots`);
    expect(await count("api_price_levels")).toBe(2);
    expect((await pg.db.execute(sql`SELECT item_id FROM auctions.live_api_price_levels`)).rows).toEqual([{ item_id: 900002 }]);
    expect(await getLatestPriceLevels(pg.db, { marketId, itemIds: [900001] })).toEqual([]);
    expect(await getLatestPriceLevels(pg.db, { marketId, itemIds: [900002] })).toMatchObject([
      { itemId: 900002, source: "blizzard", levels: [{ unitPrice: 100, quantity: 3 }] },
    ]);
    expect((await purgeExpiredApiData(pg.db)).priceLevels).toBe(1);
    expect(await count("api_price_levels")).toBe(1);
    expect(await getLatestPriceLevels(pg.db, { marketId, itemIds: [900002] })).toHaveLength(1);
  });
});

describe("item names", () => {
  it("stores Blizzard's names under the 30-day rule, records unknown ids, and never touches auctions.items", async () => {
    await run({ nameBudget: 1000 });
    const names = await pg.db.execute(sql`
      SELECT item_id, found, name, expires_at <= fetched_at + interval '30 days' AS within FROM auctions.api_item_names ORDER BY item_id`);
    expect(names.rows.length).toBe(70);
    expect(names.rows.every((r) => r.within === true)).toBe(true);
    expect(names.rows.find((r) => r.item_id === 900001)).toMatchObject({ found: true, name: "Made-up Blade" });
    expect(names.rows.find((r) => r.item_id === 900002)).toMatchObject({ found: false, name: null });
    expect(await count("items")).toBe(0);

    // A second run asks for nothing new.
    events = [];
    state.requests = [];
    await run({ nameBudget: 1000 });
    expect(state.requests.filter((r) => r.path.startsWith("/data/wow/item/"))).toEqual([]);
  });

  it("refreshes found names before they lapse, but asks again about a missing one only after it expired", async () => {
    await run({ nameBudget: 1000 });
    // Bring one found and one missing record inside the refresh window.
    await pg.db.execute(sql`UPDATE auctions.api_item_names SET expires_at = now() + interval '1 day' WHERE item_id IN (900001, 900002)`);
    state.requests = [];
    await run({ nameBudget: 1000 });
    expect(state.requests.filter((r) => r.path.startsWith("/data/wow/item/")).map((r) => r.path)).toEqual(["/data/wow/item/900001"]);
    const rows = await pg.db.execute(sql`
      SELECT item_id, expires_at > now() + interval '20 days' AS renewed FROM auctions.api_item_names WHERE item_id IN (900001, 900002) ORDER BY item_id`);
    expect(rows.rows.map((r) => r.renewed)).toEqual([true, false]);
  });

  it("spends at most the budget per run", async () => {
    await run({ nameBudget: 5 });
    expect(await count("api_item_names")).toBe(5);
    expect(events.find((e) => e.event === "feed.names")?.fields.asked).toBe(5);
  });
});

describe("item details", () => {
  // A made-up recipe nobody lists, what it makes, and a material.
  const boots = { id: 901001, name: "Made-up Boots", class: [4, "Armor"] as [number, string], subclass: [1, "Cloth"] as [number, string], slot: ["FEET", "Feet"] as [string, string], level: 41, requiredLevel: 36, stats: [["Agility", 7]] as [string, number][] };
  const pattern = { id: 901000, name: "Pattern: Made-up Boots", makes: boots, materials: [[901002, "Made-up Thread", 3]] as [number, string, number][] };
  beforeEach(() => {
    Object.assign(state.items, { 901000: itemRecord(pattern), 901001: itemRecord(boots), 901002: itemRecord({ id: 901002, name: "Made-up Thread", reagent: true }) });
  });

  it("come with the name in one call, and expire with it", async () => {
    state.items[900001] = itemRecord({ ...boots, id: 900001, name: "Made-up Blade" });
    await run({ nameBudget: 1000 });
    expect(askedItems().filter((id) => id === 900001)).toHaveLength(1);
    const row = await pg.db.execute(sql`
      SELECT item_class_id, item_class, item_subclass_id, item_subclass, inventory_type, item_level, required_level,
             expires_at <= fetched_at + interval '30 days' AS within
        FROM auctions.live_api_item_details WHERE item_id = 900001`);
    expect(row.rows).toEqual([
      { item_class_id: 4, item_class: "Armor", item_subclass_id: 1, item_subclass: "Cloth", inventory_type: "FEET", item_level: 41, required_level: 36, within: true },
    ]);
    expect(await findItemDetails(pg.db, 900001)).toMatchObject({ status: "found", details: { name: "Made-up Blade", slot: "Feet", stats: ["+7 Agility"] } });
    expect(await findItemDetails(pg.db, 900002)).toEqual({ status: "no_record", known: null });
    expect(await findItemDetails(pg.db, 999999)).toEqual({ status: "not_yet", known: null });
    expect(await count("items")).toBe(0);

    // Past its expiry the row is not read, and the purge deletes it.
    await pg.db.execute(sql`UPDATE auctions.api_item_names SET expires_at = fetched_at + interval '1 microsecond'`);
    expect((await getItemDetails(pg.db, [900001])).size).toBe(0);
    await purgeExpiredApiData(pg.db);
    expect(await count("api_item_names")).toBe(0);
  });

  it("are fetched first for the items a section wants, then for what their recipes make and take", async () => {
    await run({ nameBudget: 5 }, { wantedItems: [901500, 901000] });
    // 901500 has no record. What is left of the budget goes to the most-listed item.
    expect(askedItems()).toEqual([901500, 901000, 901001, 901002, 900001]);
    expect(events.find((e) => e.event === "feed.names")?.fields).toEqual({ asked: 5, found: 4, failed: 0 });

    state.requests = [];
    await run({ nameBudget: 5 }, { wantedItems: [901500, 901000] });
    expect(askedItems().every((id) => id < 901000)).toBe(true);
  });

  it("are looked up even when the auction data is refused", async () => {
    state.auctions = makeAuctions(10);
    const { ok } = await run({ nameBudget: 5 }, { wantedItems: [901000] });
    expect(ok).toBe(false);
    expect(askedItems()).toEqual([901000, 901001, 901002]);
  });

  it("are fetched soon for a name stored without them, and again when the shape changes", async () => {
    await run({ nameBudget: 1000 });
    // As v0.3.0 stored it: a live name, no details.
    await pg.db.execute(sql`
      UPDATE auctions.api_item_names SET details = NULL, details_version = NULL WHERE item_id = 900001`);
    await pg.db.execute(sql`UPDATE auctions.api_item_names SET details_version = 30000 WHERE item_id = 900500`);
    expect(await findItemDetails(pg.db, 900001)).toEqual({ status: "not_yet", known: { id: 900001, name: "Made-up Blade", quality: 1, namedBy: "blizzard" } });
    state.requests = [];
    await run({ nameBudget: 1000 });
    expect(askedItems().sort()).toEqual([900001, 900500]);
    expect((await getItemDetails(pg.db, [900001, 900500])).size).toBe(2);
  });

  it("wait for the next run when one lookup fails, and stop when Blizzard keeps failing or refuses", async () => {
    // One wanted item and one that is wanted and listed fail. Each is asked for once, and both count towards the budget.
    state.itemErrors = { 901000: 500, 900001: 500 };
    await run({ nameBudget: 5 }, { wantedItems: [901000, 900001, 901001] });
    expect(askedItems()).toEqual([901000, 900001, 901001, 900002, 900003]);
    expect(events.find((e) => e.event === "feed.names")?.fields).toEqual({ asked: 3, found: 1, failed: 2 });
    expect(await findItemDetails(pg.db, 901000)).toEqual({ status: "not_yet", known: null });

    // The next run asks again.
    state.requests = [];
    state.itemErrors = {};
    await run({ nameBudget: 2 }, { wantedItems: [901000, 900001, 901001] });
    expect(askedItems()).toEqual([901000, 900001]);

    await pg.db.execute(sql`TRUNCATE auctions.api_item_names`);
    state.requests = [];
    state.itemErrors = { 901001: 429 };
    await run({ nameBudget: 1000 }, { wantedItems: [901000, 901001, 901002] });
    expect(askedItems()).toEqual([901000, 901001]);
    // What was looked up before the stop is kept.
    expect(await count("api_item_names")).toBe(1);

    state.requests = [];
    state.itemErrors = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [900001 + i, 503]));
    await run({ nameBudget: 1000 });
    expect(askedItems()).toHaveLength(5);
  });

  it("stop in time for the job's deadline and keep what they have", async () => {
    const start = Date.now();
    // The clock reaches the end of the window after the second lookup.
    const now = () => new Date(start + (askedItems().length >= 2 ? LOOKUP_WINDOW_MS : 0));
    await run({ nameBudget: 1000 }, { wantedItems: [901001, 901002, 901000], now });
    expect(askedItems()).toEqual([901001, 901002]);
    expect(await count("api_item_names")).toBe(2);
    expect(events.find((e) => e.event === "feed.names")?.fields).toMatchObject({ asked: 2, stoppedBy: "time" });
  });
});

describe("hourly retention", () => {
  it("keeps older observations through a fresh run and purges only expired snapshots and their prices", async () => {
    const marketId = await ensureMarket(pg.db, MARKET[0]!);
    const now = Date.now();
    const retention = 29 * DAY + 12 * 3_600_000;
    const times = [30 * DAY, retention + 60_000, retention - 60_000, 28 * DAY + 3_600_000,
      2 * DAY + 2 * 3_600_000, 2 * DAY + 3_600_000, 25 * 3_600_000]
      .map((age) => new Date(now - age));
    for (const fetchedAt of times) {
      await writeSnapshot(pg.db, {
        marketId, houseId: HOUSE, fetchedAt, auctionsModifiedAt: fetchedAt, commoditiesModifiedAt: fetchedAt,
        auctionCount: 5, commodityCount: 0, skippedCount: 0, levels: [],
        rows: [{ itemId: 900999, suffixId: 0, auctions: 5, quantity: 5, minUnitBuyout: 100, medianUnitBuyout: 100,
          thirdUnitBuyout: 100, middleUnitBuyout: 100 }],
      });
    }
    // Even before purging, the views hide observations just past 708 hours
    // and serve the one just inside the window.
    for (const table of ["live_api_snapshots", "live_api_item_prices"]) {
      const live = await pg.db.execute(sql.raw(`SELECT fetched_at FROM auctions.${table} ORDER BY fetched_at`));
      expect(live.rows.map((r) => new Date(r.fetched_at as string).getTime())).toEqual(times.slice(2).map((t) => t.getTime()));
    }
    state.lastModified = new Date(now - 60_000).toUTCString();
    expect((await run()).outcomes[0]!.status).toBe("written");
    expect(PRICE_RETENTION_MS).toBe(retention);
    const kept = await snapshots();
    expect(kept.slice(0, -1).map((s) => s.fetched.getTime())).toEqual(times.slice(2).map((t) => t.getTime()));
    expect(kept).toHaveLength(times.length - 1);
    const prices = await pg.db.execute(sql`SELECT fetched_at FROM auctions.api_item_prices WHERE item_id = 900999 ORDER BY fetched_at`);
    expect(prices.rows.map((r) => new Date(r.fetched_at as string).getTime())).toEqual(times.slice(2).map((t) => t.getTime()));
    // Unchanged hours neither add an observation nor remove any live older ones.
    expect((await run()).outcomes[0]!.status).toBe("unchanged");
    expect(await snapshots()).toEqual(kept);
  });

  it("preserves existing 29-day expiries and purges them on their original deadline", async () => {
    const marketId = await ensureMarket(pg.db, MARKET[0]!);
    await pg.db.execute(sql`
      WITH snapshots AS (
        INSERT INTO auctions.api_snapshots (market_id, fetched_at, expires_at)
        SELECT ${marketId}, now() - age, now() - age + interval '29 days'
          FROM (VALUES (interval '29 days 1 minute'), (interval '28 days')) ages(age)
        RETURNING id, market_id, fetched_at, expires_at
      )
      INSERT INTO auctions.api_item_prices
        (snapshot_id, market_id, fetched_at, expires_at, item_id, suffix_id, auctions, quantity, min_unit_buyout, median_unit_buyout)
      SELECT id, market_id, fetched_at, expires_at, 900999, 0, 5, 5, 100, 100 FROM snapshots`);
    const before = await snapshots();
    expect(before.map((s) => s.expires.getTime() - s.fetched.getTime())).toEqual([29 * DAY, 29 * DAY]);
    state.lastModified = new Date(Date.now() - 60_000).toUTCString();
    expect((await run()).outcomes[0]!.status).toBe("written");
    const kept = await snapshots();
    expect(kept).toHaveLength(2);
    expect(kept[0]).toEqual(before[1]);
    const prices = await pg.db.execute(sql`
      SELECT snapshot_id, expires_at FROM auctions.api_item_prices WHERE item_id = 900999`);
    expect(prices.rows).toHaveLength(1);
    expect(Number(prices.rows[0]!.snapshot_id)).toBe(before[1]!.id);
    expect(new Date(prices.rows[0]!.expires_at as string)).toEqual(before[1]!.expires);
  });
});
