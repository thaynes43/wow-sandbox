import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { users } from "@wow/db";
import { startTestPostgres, type TestPostgres } from "@wow/db/testing";
import { ensureMarket, storeItems, writeSnapshot } from "../feed/store.js";
import { getItemOverview } from "../blizzard-queries.js";
import { getLatestPriceLevels } from "../price-levels.js";
import { findMarket, getItemHistory, getItemPrices, getLatestScan } from "../queries.js";
import { getItemRecords } from "../records.js";
import { seedSampleData } from "../seed.js";
import { chooseHouse } from "./choose-house.js";
import { EXPORT_LIMITS } from "./limits.js";
import { findUploadMarket } from "./market-key.js";
import { readExport } from "./read-export.js";
import { summarizeHouse } from "./summarize-house.js";
import { asBytes, fakeExport, fakeMarket, type FakeHouse, type FakeListing } from "../testing/export-file.js";
import {
  claimUploadLink,
  createUploadLink,
  findPersonByEmail,
  findUploadLink,
  getUpload,
  lastUploadMarket,
  listUploads,
  removeUpload,
  removeUploadsOf,
  runUpload,
  startUpload,
  takeUploadSlot,
  UploadNotStarted,
} from "./uploads.js";

// Uploads against a real Postgres: what is stored, what is not, and records.

const HOUR = 3600;
const NOW = Math.floor(Date.now() / 1000);
let pg: TestPostgres;
let ann: string;
let ben: string;
let cat: string;
const events: { event: string; fields: Record<string, unknown> }[] = [];

beforeAll(async () => {
  pg = await startTestPostgres();
  const made = await pg.db
    .insert(users)
    .values([{ email: "ann@example.test" }, { email: "ben@example.test" }, { email: "cat@example.test" }])
    .returning({ id: users.id });
  [ann, ben, cat] = made.map((u) => u.id) as [string, string, string];
});
afterAll(async () => {
  await pg?.stop();
});
beforeEach(async () => {
  events.length = 0;
  await pg.db.execute(sql`
    TRUNCATE auctions.uploads, auctions.name_reports, auctions.scans, auctions.items, auctions.item_variants,
             auctions.api_snapshots, auctions.api_item_names, auctions.markets CASCADE`);
});

const filler = (seen: number, n = 120): FakeListing[] => Array.from({ length: n }, () => ({ itemId: 900_900, name: "Filler", buyout: 10, seen }));
const priced = (seen: number, itemId: number, ...buyouts: number[]): FakeListing[] =>
  buyouts.map((buyout) => ({ itemId, name: `Thing ${"ABCDEFGHIJ"[itemId % 10]}x`, buyout, seen }));

/** A complete scan `at` (unix seconds) unless told otherwise. */
const houseAt = (at: number, listings: Iterable<FakeListing>, over: Partial<FakeHouse> = {}): FakeHouse => ({
  key: "_Alliance",
  listings,
  lastFullScan: at,
  ...over,
});

async function upload(houses: FakeHouse[], options: { user?: string; market?: string } = {}) {
  const started = await startUpload(pg.db, { userId: options.user ?? ann, market: options.market ?? "us-normal-alliance" });
  return runUpload(pg.db, started, asBytes(fakeExport(houses)), { log: (event, fields) => events.push({ event, fields }) });
}
const marketId = async (slug = "us-normal-alliance") => (await findMarket(pg.db, slug))!.id;
const count = async (table: string) => Number((await pg.db.execute(sql.raw(`SELECT count(*) AS n FROM ${table}`))).rows[0]!.n);
async function notStarted(work: () => Promise<unknown> | unknown): Promise<string> {
  try {
    await work();
  } catch (error) {
    if (error instanceof UploadNotStarted) return error.code;
    throw error;
  }
  return "started";
}

describe("an upload", () => {
  it("stores the scan, its prices, levels and names, and says who and what", async () => {
    const at = NOW - HOUR;
    const result = await upload([
      houseAt(at, [
        ...filler(at - 5),
        ...priced(at - 5, 900_001, 500, 700, 900),
        { itemId: 900_003, name: "Tin Hat of the Stoat", bonusIds: [13_901], buyout: 4000, seen: at - 5, seller: "Zyxwv Madeupsson" },
      ]),
    ]);
    expect(result).toMatchObject({
      status: "stored", complete: true, message: null, marketLabel: "US Normal Alliance", listings: 124, items: 3, namesAdded: 3, via: "site",
      skipped: { bad: 0, multiBonus: 0, gone: 0 },
    });
    expect(result.scannedAt).toEqual(new Date(at * 1000));
    const market = await marketId();
    expect(await getItemPrices(pg.db, { itemId: 900_001, marketId: market })).toMatchObject([
      { source: "upload", complete: true, auctions: 3, minUnitBuyout: 500, medianUnitBuyout: 700 },
    ]);
    const [levels] = await getLatestPriceLevels(pg.db, { marketId: market, itemIds: [900_001] });
    expect(levels!.levels.map((l) => l.unitPrice)).toEqual([500, 700, 900]);
    expect(await getItemOverview(pg.db, 900_003, market)).toMatchObject({ name: "Tin Hat", variants: [{ suffixId: 13_901, suffixName: "of the Stoat" }] });
    const row = (await pg.db.execute(sql`SELECT uploaded_by, source FROM auctions.scans`)).rows[0]!;
    expect(row).toEqual({ uploaded_by: ann, source: "upload" });
  });

  it("stores and logs no player's name and no server key", async () => {
    const at = NOW - HOUR;
    await upload([houseAt(at, filler(at - 5).map((l) => ({ ...l, seller: "Zyxwv Madeupsson" })), { key: "Qqrealm_Alliance" })]);
    const tables = await pg.db.execute(sql`
      SELECT table_schema || '.' || table_name AS name FROM information_schema.tables
       WHERE table_schema IN ('auctions', 'public') AND table_type = 'BASE TABLE'`);
    for (const { name } of tables.rows) {
      const hits = await pg.db.execute(sql.raw(`SELECT count(*) AS n FROM ${String(name)} t WHERE t::text ~ 'Zyxwv|Madeupsson|Qqrealm'`));
      expect(Number(hits.rows[0]!.n), String(name)).toBe(0);
    }
    expect(JSON.stringify(events)).not.toMatch(/Zyxwv|Madeupsson|Qqrealm/);
  });

  it("knows the same scan again, whoever sends it", async () => {
    const at = NOW - HOUR;
    await upload([houseAt(at, filler(at - 5))]);
    const again = await upload([houseAt(at, filler(at - 5))], { user: ben });
    expect(again).toMatchObject({ status: "duplicate", message: "This scan was already uploaded." });
    expect(await count("auctions.scans")).toBe(1);
  });

  it("adds an older scan to the history without touching the newest prices", async () => {
    const [newer, older] = [NOW - HOUR, NOW - 30 * HOUR];
    await upload([houseAt(newer, [...filler(newer), ...priced(newer, 900_001, 500, 510)])]);
    const result = await upload([houseAt(older, [...filler(older), ...priced(older, 900_001, 300, 310)])]);
    expect(result).toMatchObject({ status: "stored", message: "Older than the newest scan, so it was added to the history only." });
    const market = await marketId();
    expect((await getItemPrices(pg.db, { itemId: 900_001, marketId: market }))[0]!.minUnitBuyout).toBe(500);
    expect((await getLatestPriceLevels(pg.db, { marketId: market, itemIds: [900_001] }))[0]!.levels[0]!.unitPrice).toBe(500);
    const history = await getItemHistory(pg.db, { itemId: 900_001, suffixId: 0, marketId: market });
    expect(history.points.map((p) => p.minUnitBuyout)).toEqual([300, 500]);
  });

  it("replaces sample data with the first real scan, in that market only", async () => {
    await seedSampleData(pg.db);
    const at = NOW - HOUR;
    await upload([houseAt(at, filler(at))]);
    const left = await pg.db.execute(sql`
      SELECT m.slug, c.source, count(*)::int AS n FROM auctions.scans c JOIN auctions.markets m ON m.id = c.market_id GROUP BY 1, 2 ORDER BY 1`);
    expect(left.rows).toEqual([
      { slug: "us-normal-alliance", source: "upload", n: 1 },
      { slug: "us-normal-horde", source: "seed", n: expect.any(Number) },
    ]);
  });

  it("keeps nothing of a refused file but the reason", async () => {
    const at = NOW - HOUR;
    const result = await upload([houseAt(at, filler(at), { key: "_Horde" })]);
    expect(result).toMatchObject({ status: "refused", reason: "wrong_market", listings: null });
    expect(await count("auctions.scans")).toBe(0);
    expect(await count("auctions.markets")).toBe(0);
    const cut = await startUpload(pg.db, { userId: ann, market: "us-normal-alliance" });
    expect(await runUpload(pg.db, cut, asBytes([[...fakeExport([houseAt(at, filler(at))])].join("").slice(0, 9000)]))).toMatchObject({ status: "refused", reason: "cut_short" });
  });

  it("notes a connection that broke, and stores nothing", async () => {
    const started = await startUpload(pg.db, { userId: ann, market: "us-normal-alliance" });
    const result = await runUpload(
      pg.db,
      started,
      (async function* () {
        yield Buffer.from("AucScanData = {");
        throw new Error("socket hang up");
      })(),
    );
    expect(result).toMatchObject({ status: "failed", reason: "interrupted" });
  });
});

describe("a partial scan", () => {
  const stale = (at: number, listings: FakeListing[]) => houseAt(at, listings, { lastScan: at + 3 * HOUR });

  it("shows as newest prices, and is no history and no record", async () => {
    const [first, second] = [NOW - 100 * HOUR, NOW - 5 * HOUR];
    await upload([houseAt(first, [...filler(first), ...priced(first, 900_001, 500, 510)])]);
    const result = await upload([stale(second, [...filler(second), ...priced(second, 900_001, 9000, 9100)])]);
    expect(result).toMatchObject({ status: "stored", complete: false, reason: "partial" });
    expect(result.message).toBe("Used as newest prices only, not for history or records.");
    const market = await marketId();
    expect((await getItemPrices(pg.db, { itemId: 900_001, marketId: market }))[0]).toMatchObject({ minUnitBuyout: 9000, complete: false });
    expect(await getLatestScan(pg.db, { marketId: market })).toMatchObject({ complete: false });
    expect((await findMarket(pg.db, "us-normal-alliance"))!.latestScanComplete).toBe(false);
    expect((await getItemHistory(pg.db, { itemId: 900_001, suffixId: 0, marketId: market })).points).toHaveLength(1);
    expect(await getItemRecords(pg.db, { itemId: 900_001, suffixId: 0, marketId: market })).toMatchObject({ scans: 1, low: { copper: 500 }, high: { copper: 500 } });
    // The planner keeps the complete scan's levels.
    expect((await getLatestPriceLevels(pg.db, { marketId: market, itemIds: [900_001] }))[0]!.levels[0]!.unitPrice).toBe(500);
  });

  it("goes when a newer scan arrives, and does not come after one", async () => {
    const [a, b, c] = [NOW - 9 * HOUR, NOW - 6 * HOUR, NOW - HOUR];
    await upload([stale(b, filler(b))]);
    expect(await upload([stale(a, filler(a))])).toMatchObject({ status: "refused", reason: "old_partial" });
    await upload([houseAt(c, filler(c))]);
    const left = await pg.db.execute(sql`SELECT complete FROM auctions.scans`);
    expect(left.rows).toEqual([{ complete: true }]);
  });

  it("does not keep an older complete scan from supplying the price levels", async () => {
    const [older, newer] = [NOW - 5 * HOUR, NOW - 4 * HOUR];
    await upload([stale(newer, [...filler(newer), ...priced(newer, 900_001, 9000)])]);
    await upload([houseAt(older, [...filler(older), ...priced(older, 900_001, 500, 510)])]);
    const market = await marketId();
    expect((await getLatestPriceLevels(pg.db, { marketId: market, itemIds: [900_001] }))[0]!.levels[0]!.unitPrice).toBe(500);
    expect((await getItemPrices(pg.db, { itemId: 900_001, marketId: market }))[0]!.minUnitBuyout).toBe(9000);
  });

  it("gives way to a complete picture of the same scan", async () => {
    const at = NOW - 5 * HOUR;
    await upload([stale(at, filler(at))]);
    expect(await upload([houseAt(at, filler(at, 200))])).toMatchObject({ status: "stored", complete: true, listings: 200 });
    expect(await count("auctions.scans")).toBe(1);
  });
});

/** The auction browser's ranking prices, which nothing here reads (ADR-006). */
const unranked = { thirdUnitBuyout: null, middleUnitBuyout: null };

describe("the comparison with Blizzard", () => {
  /** Puts a made-up house into the API tables as the feed would. */
  async function blizzardHas(slug: "us-normal-alliance" | "us-pvp-alliance", options: { seed: number; at: number }) {
    const market = findUploadMarket(slug)!;
    const id = await ensureMarket(pg.db, { ...market, houseId: 1 } as never);
    const houses = await readExport(asBytes(fakeExport([houseAt(options.at, fakeMarket({ listings: 6000, items: 1500, at: options.at - 100, seed: options.seed }))])));
    const { house, scan } = chooseHouse(houses, market, NOW);
    const { rows } = await summarizeHouse(house, scan, NOW);
    const when = new Date(options.at * 1000);
    await writeSnapshot(pg.db, {
      marketId: id, houseId: 1, fetchedAt: new Date(), auctionsModifiedAt: when, commoditiesModifiedAt: when,
      auctionCount: 1, commodityCount: 1, skippedCount: 0, rows: rows.map((r) => ({ ...r, ...unranked })), levels: [],
    });
  }
  const send = (seed: number, moved: number, at: number) =>
    upload([houseAt(at, fakeMarket({ listings: 6000, items: 1500, at: at - 100, seed, moved }))]);

  it("lets the same house through, even when a third or half of its prices moved", async () => {
    const at = NOW - HOUR;
    await blizzardHas("us-normal-alliance", { seed: 11, at });
    for (const [i, moved] of [0, 0.33, 0.5].entries()) expect(await send(11, moved, at + 60 * i), `moved ${moved}`).toMatchObject({ status: "stored" });
  });

  it("holds another house's scan and stores nothing of it", async () => {
    const at = NOW - HOUR;
    await blizzardHas("us-normal-alliance", { seed: 11, at });
    for (const seed of [12, 13, 14]) {
      const held = await send(seed, 0, at);
      expect(held).toMatchObject({ status: "held", reason: "market_mismatch", listings: null });
      expect(held.message).toContain("US Normal Alliance");
    }
    expect(await count("auctions.scans")).toBe(0);
    // Nothing about the comparison is kept or logged.
    expect(events.map((e) => Object.keys(e.fields).sort())).toEqual(Array(3).fill(["reason", "status", "upload"]));
  });

  it("does not judge without a snapshot close to the scan", async () => {
    await blizzardHas("us-normal-alliance", { seed: 11, at: NOW - 8 * HOUR });
    expect(await send(12, 0, NOW - HOUR)).toMatchObject({ status: "stored" });
  });
});

describe("names from uploads", () => {
  /** Names as the feed stores them from Blizzard. */
  const blizzardNames = (names: { itemId: number; name: string }[]) =>
    storeItems(pg.db, names.map((n) => ({ ...n, found: true, quality: 1, category: null, details: null })));
  const at = (i: number) => NOW - 20 * HOUR + i * HOUR;
  const nameOf = async (id: number) => (await getItemOverview(pg.db, id, null))?.name;
  const say = (i: number, user: string, name: string, itemId = 900_005) =>
    upload([houseAt(at(i), [...filler(at(i)), { itemId, name, buyout: 100, seen: at(i) }])], { user });

  it("names an item once, and it takes two people to change it", async () => {
    await say(0, ann, "Tin Kettle");
    expect(await nameOf(900_005)).toBe("Tin Kettle");
    await say(1, ben, "Silly Name");
    expect(await nameOf(900_005)).toBe("Tin Kettle");
    // Not even the person who named it, alone.
    await say(2, ann, "Another Name");
    expect(await nameOf(900_005)).toBe("Tin Kettle");
    await say(3, cat, "Silly Name");
    expect(await nameOf(900_005)).toBe("Silly Name");
  });

  it("leaves an item unnamed rather than take a bad name, and still keeps its price", async () => {
    const result = await say(0, ann, "|cffff0000Buy gold|r");
    expect(result).toMatchObject({ status: "stored", items: 2, namesAdded: 1 });
    expect(await nameOf(900_005)).toBe("Item 900005");
    const latest = await getLatestScan(pg.db, { marketId: await marketId() });
    expect(latest!.rows.find((r) => r.itemId === 900_005)).toMatchObject({ name: "Item 900005", nameKnown: false, minUnitBuyout: 100 });
  });

  it("believes Blizzard's live name over an upload's, and copies neither into the other", async () => {
    await blizzardNames([{ itemId: 900_005, name: "Proper Kettle" }]);
    await say(0, ann, "Fake Kettle");
    expect(await nameOf(900_005)).toBe("Proper Kettle");
    expect((await pg.db.execute(sql`SELECT id FROM auctions.items WHERE id = 900005`)).rows).toEqual([]);
    expect((await pg.db.execute(sql`SELECT 1 FROM auctions.name_reports WHERE ref_id = 900005`)).rows).toEqual([]);
  });

  it("takes no names from an upload that contradicts many known ones", async () => {
    const goods = (suffix: string): FakeListing[] =>
      Array.from({ length: 60 }, (_, i) => ({ itemId: 900_100 + i, name: `Good ${"abcdefghij"[i % 10]}${"klmnop"[Math.floor(i / 10)]} ${suffix}`, buyout: 50, seen: at(0) }));
    await blizzardNames(goods("right").slice(0, 30));
    const result = await upload([houseAt(at(0), [...filler(at(0)), ...goods("anders")])]);
    expect(result).toMatchObject({ status: "stored", namesAdded: 0 });
    expect(await count("auctions.items")).toBe(0);
    expect(await upload([houseAt(at(1), [...filler(at(1)), ...goods("right")])])).toMatchObject({ namesAdded: 61 });
  });

  it("names a suffix for every item that has it, also one only Blizzard lists", async () => {
    await upload([houseAt(at(0), [...filler(at(0)), { itemId: 900_003, name: "Tin Hat of the Stoat", bonusIds: [13_901], buyout: 40, seen: at(0) }])]);
    const id = await marketId();
    await writeSnapshot(pg.db, {
      marketId: id, houseId: 1, fetchedAt: new Date(), auctionsModifiedAt: null, commoditiesModifiedAt: null, auctionCount: 1, commodityCount: 0, skippedCount: 0,
      rows: [{ itemId: 900_777, suffixId: 13_901, auctions: 1, quantity: 1, minUnitBuyout: 5, medianUnitBuyout: 5, ...unranked }], levels: [],
    });
    expect((await getItemOverview(pg.db, 900_777, id))!.variants).toEqual([{ suffixId: 13_901, suffixName: "of the Stoat" }]);
    // A later scan's new variant is named without saying so again.
    await upload([houseAt(at(1), [...filler(at(1)), { itemId: 900_004, name: "Hat <b>", bonusIds: [13_901], buyout: 40, seen: at(1) }])], { user: ben });
    expect((await getItemOverview(pg.db, 900_004, id))!.variants).toEqual([{ suffixId: 13_901, suffixName: "of the Stoat" }]);
  });
});

describe("taking uploads back", () => {
  it("removes one's own upload only, and an empty market with it", async () => {
    const at = NOW - HOUR;
    const mine = await upload([houseAt(at, filler(at))]);
    expect(await removeUpload(pg.db, { userId: ben, id: mine.id })).toBe(false);
    expect(await removeUpload(pg.db, { userId: ann, id: mine.id })).toBe(true);
    expect(await removeUpload(pg.db, { userId: ann, id: mine.id })).toBe(false);
    expect(await count("auctions.scans")).toBe(0);
    expect(await count("auctions.markets")).toBe(0);
    expect(await getUpload(pg.db, { userId: ann, id: mine.id })).toMatchObject({ status: "removed" });
    // The scan can be sent again, to the right market.
    expect(await upload([houseAt(at, filler(at))], { market: "us-pvp-alliance" })).toMatchObject({ status: "stored" });
  });

  it("removes everything one person sent, with the names only they gave", async () => {
    const at = (i: number) => NOW - 20 * HOUR + i * HOUR;
    const send = (i: number, user: string, name: string, suffix: string) =>
      upload([houseAt(at(i), [...filler(at(i)), { itemId: 900_005, name, buyout: 1, seen: at(i) }, { itemId: 900_006, name: `Pan ${suffix}`, bonusIds: [13_905], buyout: 9, seen: at(i) }])], { user });
    await send(0, ann, "Bad Name", "of Badness");
    await send(1, ben, "Good Name", "of the Heron");
    expect((await getItemOverview(pg.db, 900_005, null))!.name).toBe("Bad Name");
    expect(await findPersonByEmail(pg.db, "Ann@Example.test")).toBe(ann);
    expect(await findPersonByEmail(pg.db, "nobody@example.test")).toBeNull();
    expect(await removeUploadsOf(pg.db, { userId: ann, dryRun: true })).toEqual({ scans: 1, names: 3 });
    expect(await count("auctions.scans")).toBe(2);
    await removeUploadsOf(pg.db, { userId: ann, dryRun: false });
    expect(await count("auctions.scans")).toBe(1);
    expect((await getItemOverview(pg.db, 900_005, null))!.name).toBe("Good Name");
    expect((await getItemOverview(pg.db, 900_006, null))!.variants).toEqual([{ suffixId: 13_905, suffixName: "of the Heron" }]);
    await removeUploadsOf(pg.db, { userId: ben, dryRun: false });
    expect(await count("auctions.items")).toBe(0);
  });
});

describe("upload links and limits", () => {
  const market = "us-normal-alliance";

  it("work once, for the person they were made for", async () => {
    const link = await createUploadLink(pg.db, { userId: ben, market });
    expect(await findUploadLink(pg.db, link.token)).toEqual({ userId: ben, marketSlug: market, expiresAt: link.expiresAt });
    const tries = await Promise.allSettled([claimUploadLink(pg.db, link.token), claimUploadLink(pg.db, link.token)]);
    expect(tries.map((t) => t.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await notStarted(() => findUploadLink(pg.db, link.token))).toBe("bad_link");
    const claimed = tries.find((t) => t.status === "fulfilled") as PromiseFulfilledResult<Awaited<ReturnType<typeof claimUploadLink>>>;
    const at = NOW - HOUR;
    const done = await runUpload(pg.db, claimed.value, asBytes(fakeExport([houseAt(at, filler(at))])));
    expect(done).toMatchObject({ status: "stored", via: "link" });
    expect(await getUpload(pg.db, { userId: ann, id: link.id })).toBeNull();
    expect(await getUpload(pg.db, { userId: ben, id: link.id })).toMatchObject({ status: "stored" });
  });

  it("are told apart from links this site never made", async () => {
    const link = await createUploadLink(pg.db, { userId: ben, market });
    await claimUploadLink(pg.db, link.token);
    await expect(findUploadLink(pg.db, link.token)).rejects.toMatchObject({ code: "bad_link", known: true });
    await expect(findUploadLink(pg.db, "a".repeat(43))).rejects.toMatchObject({ code: "bad_link", known: false });
  });

  it("expire, and only their hash is stored", async () => {
    const link = await createUploadLink(pg.db, { userId: ben, market });
    const row = (await pg.db.execute(sql`SELECT u::text AS all FROM auctions.uploads u`)).rows[0]!;
    expect(String(row.all)).not.toContain(link.token);
    await pg.db.execute(sql`UPDATE auctions.uploads SET link_expires_at = now() - interval '1 second'`);
    expect(await notStarted(() => findUploadLink(pg.db, link.token))).toBe("bad_link");
    expect(await notStarted(() => claimUploadLink(pg.db, link.token))).toBe("bad_link");
    expect(await getUpload(pg.db, { userId: ben, id: link.id })).toMatchObject({ status: "expired" });
    for (const token of ["", "x", "'; DROP TABLE auctions.scans; --", "a".repeat(43)]) expect(await notStarted(() => findUploadLink(pg.db, token))).toBe("bad_link");
  });

  it("need a market the site knows", async () => {
    for (const bad of ["", "us-normal", "xx-normal-alliance", "us-normal-neutral"]) {
      expect(await notStarted(() => createUploadLink(pg.db, { userId: ann, market: bad }))).toBe("unknown_market");
      expect(await notStarted(() => startUpload(pg.db, { userId: ann, market: bad }))).toBe("unknown_market");
    }
  });

  it("stop after a day's worth, per person", async () => {
    await pg.db.execute(sql`
      INSERT INTO auctions.uploads (user_id, via, market_slug, status) SELECT ${ann}, 'site', ${market}, 'refused' FROM generate_series(1, ${EXPORT_LIMITS.perUserPerDay})`);
    expect(await notStarted(() => startUpload(pg.db, { userId: ann, market }))).toBe("too_many");
    expect(await notStarted(() => createUploadLink(pg.db, { userId: ann, market }))).toBe("too_many");
    expect(await notStarted(() => startUpload(pg.db, { userId: ben, market }))).toBe("started");
  });

  it("share a few reading slots", async () => {
    const free = Array.from({ length: EXPORT_LIMITS.concurrent }, () => takeUploadSlot());
    expect(await notStarted(() => takeUploadSlot())).toBe("busy");
    free[0]!();
    free[0]!();
    const again = takeUploadSlot();
    expect(await notStarted(() => takeUploadSlot())).toBe("busy");
    for (const release of [...free, again]) release();
  });

  it("remember the last market and list one's own uploads", async () => {
    expect(await lastUploadMarket(pg.db, ann)).toBeNull();
    await startUpload(pg.db, { userId: ann, market: "us-pvp-horde" });
    await startUpload(pg.db, { userId: ann, market });
    await startUpload(pg.db, { userId: ben, market: "eu-pvp-horde" });
    expect(await lastUploadMarket(pg.db, ann)).toBe(market);
    expect((await listUploads(pg.db, ann)).map((u) => u.marketSlug)).toEqual([market, "us-pvp-horde"]);
    expect(await listUploads(pg.db, ann, 1)).toHaveLength(1);
  });
});

describe("all-time records", () => {
  const DAY = 24 * HOUR;
  const start = NOW - 20 * DAY;
  /** One complete scan per entry: days after the start, and what each auction of the item asks. */
  async function records(...scans: [day: number, ...asks: number[]][]) {
    for (const [day, ...asks] of scans) {
      const at = start + Math.round(day * DAY);
      expect((await upload([houseAt(at, [...filler(at), ...priced(at, 900_001, ...asks)])])).status).toBe("stored");
    }
    const found = await getItemRecords(pg.db, { itemId: 900_001, suffixId: 0, marketId: await marketId() });
    return { low: found?.low?.copper ?? null, high: found?.high?.copper ?? null, scans: found?.scans ?? 0, found };
  }

  it("give the lowest and highest lowest price, with dates, scans and since when", async () => {
    const { found } = await records([0, 100, 110], [1, 80, 85, 90], [2, 150, 160]);
    expect(found).toEqual({
      low: { copper: 80, at: new Date((start + DAY) * 1000) },
      high: { copper: 150, at: new Date((start + 2 * DAY) * 1000) },
      scans: 3,
      since: new Date(start * 1000),
    });
  });

  it("are not set by one absurdly cheap auction", async () => {
    expect(await records([0, 1000, 1100, 1200], [1, 1, 1000, 1100])).toMatchObject({ low: 1000, high: 1000, scans: 2 });
  });

  it("are not set by one absurdly dear auction, alone or left over", async () => {
    // Alone in several scans within two days: it can be the same auction.
    expect(await records([0, 1000, 1100], [5, 99_999_999], [5.5, 99_999_999], [6.9, 99_999_999])).toMatchObject({ low: 1000, high: 1000 });
  });

  it("are not set by a dear auction beside a fair one", async () => {
    expect(await records([0, 1000, 1100], [3, 1500, 99_999_999])).toMatchObject({ high: 1000 });
  });

  it("wait for a second auction when there is only ever one", async () => {
    expect(await records([0, 5000])).toMatchObject({ low: null, high: null, scans: 1 });
    expect(await records([1, 4000], [1.9, 4500])).toMatchObject({ low: null, high: null, scans: 3 });
    // More than two days from the first: another auction at a similar price.
    expect(await records([2.5, 6000])).toMatchObject({ low: 5000, high: 6000, scans: 4 });
  });

  it("follow a real crash and a real spike", async () => {
    expect(await records([0, 1000, 1050], [3, 90, 92, 95], [6, 9000, 9500])).toMatchObject({ low: 90, high: 9000 });
  });

  it("ignore bid-only auctions, sample data and Blizzard's data", async () => {
    await upload([houseAt(start, [...filler(start), { itemId: 900_001, name: "Thing Bx", minBid: 5, seen: start }])]);
    const alliance = await marketId();
    expect(await getItemPrices(pg.db, { itemId: 900_001, marketId: alliance })).toMatchObject([{ minUnitBuyout: null, minUnitBid: 5 }]);
    expect(await getItemRecords(pg.db, { itemId: 900_001, suffixId: 0, marketId: alliance })).toBeNull();

    await seedSampleData(pg.db);
    const horde = await marketId("us-normal-horde");
    expect(await getItemRecords(pg.db, { itemId: 2589, suffixId: 0, marketId: horde })).toBeNull();
    await writeSnapshot(pg.db, {
      marketId: horde, houseId: 1, fetchedAt: new Date(), auctionsModifiedAt: null, commoditiesModifiedAt: null, auctionCount: 1, commodityCount: 0, skippedCount: 0,
      rows: [{ itemId: 900_001, suffixId: 0, auctions: 9, quantity: 9, minUnitBuyout: 1, medianUnitBuyout: 1, ...unranked }], levels: [],
    });
    expect(await getItemRecords(pg.db, { itemId: 900_001, suffixId: 0, marketId: horde })).toBeNull();
  });

  it("change back when the upload that set one is removed", async () => {
    await records([0, 1000, 1100]);
    const at = start + DAY;
    const bad = await upload([houseAt(at, [...filler(at), ...priced(at, 900_001, 2, 3)])], { user: ben });
    const market = await marketId();
    const low = async () => (await getItemRecords(pg.db, { itemId: 900_001, suffixId: 0, marketId: market }))!.low!.copper;
    expect(await low()).toBe(2);
    await removeUpload(pg.db, { userId: ben, id: bad.id });
    expect(await low()).toBe(1000);
  });

  it("date a price by when it was seen", async () => {
    const at = start;
    await upload([houseAt(at, [...filler(at), ...priced(at + 600, 900_001, 70, 75)], { lastScan: at + 700 })]);
    const found = await getItemRecords(pg.db, { itemId: 900_001, suffixId: 0, marketId: await marketId() });
    expect(found!.low!.at).toEqual(new Date((at + 600) * 1000));
  });
});

describe("a 300,000-listing export", () => {
  it("is read in short slices, in little memory, and stored", async () => {
    const at = NOW - HOUR;
    const started = await startUpload(pg.db, { userId: ann, market: "us-normal-alliance" });
    // Made as it is read, so the file itself never exists.
    const file = asBytes(fakeExport([houseAt(at, fakeMarket({ listings: 300_000, items: 12_000, at: at - 120, seed: 5, sellers: true }))]));
    let peak = 0;
    const base = process.memoryUsage();
    const watch = setInterval(() => {
      const now = process.memoryUsage();
      peak = Math.max(peak, now.heapUsed + now.external - base.heapUsed - base.external);
    }, 25);
    const result = await runUpload(pg.db, started, file, { log: (event, fields) => events.push({ event, fields }) });
    clearInterval(watch);
    expect(result).toMatchObject({ status: "stored", complete: true, listings: 300_000, items: 12_000 });
    const done = events.find((e) => e.event === "upload.done")!.fields as { longestSliceMs: number; ms: number };
    console.log(`300,000 listings: ${done.ms} ms with making the file, longest slice ${done.longestSliceMs} ms, ${Math.round(peak / 1e6)} MB over the start`);
    // Far below the web pod's 1 GiB; generous, because CI machines vary.
    expect(peak).toBeLessThan(500e6);
    expect(done.longestSliceMs).toBeLessThan(500);
    // Seconds, not tens of seconds: a query planned badly showed up here first.
    expect(done.ms).toBeLessThan(20_000);
  }, 120_000);
});
