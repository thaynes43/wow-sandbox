import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { startTestPostgres, type TestPostgres } from "@wow/db/testing";
import { getDailyItemHistory } from "./daily-history.js";

// Every market, item and price is invented. No uploaded files are read.
let pg: TestPostgres;
let marketId: number;
let otherMarketId: number;
let today: string;
const itemId = 900880;
const otherItemId = 900881;

function day(offset: number): string {
  const date = new Date(`${today}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}
const at = (offset: number, time = "12:00:00.000") => `${day(offset)}T${time}Z`;
const read = (suffixId = 0, market = marketId, item = itemId) =>
  getDailyItemHistory(pg.db, { marketId: market, itemId: item, suffixId, today });

async function api(
  observed: string | null,
  price: number | null,
  options: { market?: number; item?: number; suffix?: number; expired?: boolean; commodities?: string; fetched?: string; absent?: boolean } = {},
): Promise<void> {
  const result = await pg.db.execute(sql`
    INSERT INTO auctions.api_snapshots (market_id, fetched_at, expires_at, auctions_modified_at, commodities_modified_at)
    VALUES (${options.market ?? marketId}, coalesce(${options.fetched ?? null}::timestamptz, now() - interval '1 hour'),
            now() + ${options.expired ? "-1 minute" : "1 day"}::interval,
            ${observed}::timestamptz, ${options.commodities ?? null}::timestamptz)
    RETURNING id`);
  if (options.absent) return;
  await pg.db.execute(sql`
    INSERT INTO auctions.api_item_prices
      (snapshot_id, market_id, fetched_at, expires_at, item_id, suffix_id, auctions, quantity, min_unit_buyout, median_unit_buyout)
    SELECT id, market_id, fetched_at, expires_at, ${options.item ?? itemId}, ${options.suffix ?? 0}, 2, 7, ${price}, ${price === null ? null : price + 10}
      FROM auctions.api_snapshots WHERE id = ${Number(result.rows[0]!.id)}`);
}

async function scan(
  observed: string,
  price: number | null,
  options: { market?: number; item?: number; suffix?: number; source?: "upload" | "seed"; complete?: boolean } = {},
): Promise<void> {
  const result = await pg.db.execute(sql`
    INSERT INTO auctions.scans (market_id, scanned_at, source, complete)
    VALUES (${options.market ?? marketId}, ${observed}::timestamptz, ${options.source ?? "upload"}, ${options.complete ?? true}) RETURNING id`);
  await pg.db.execute(sql`
    INSERT INTO auctions.scan_item_summaries
      (scan_id, market_id, scanned_at, item_id, suffix_id, auctions, quantity, min_unit_buyout, median_unit_buyout)
    SELECT id, market_id, scanned_at, ${options.item ?? itemId}, ${options.suffix ?? 0}, 3, 9, ${price}, ${price === null ? null : price + 20}
      FROM auctions.scans WHERE id = ${Number(result.rows[0]!.id)}`);
}

beforeAll(async () => {
  pg = await startTestPostgres();
  const result = await pg.db.execute(sql`
    INSERT INTO auctions.markets (region, ruleset, faction)
    VALUES ('us', 'normal', 'alliance'), ('us', 'normal', 'horde') RETURNING id`);
  marketId = Number(result.rows[0]!.id);
  otherMarketId = Number(result.rows[1]!.id);
  // Yesterday lets all clock times on the supplied "today" pass the database's
  // future-scan guard, without faking the clock used by its expiry views.
  const clock = await pg.db.execute(sql`SELECT to_char((now() AT TIME ZONE 'UTC')::date - 1, 'YYYY-MM-DD') AS day`);
  today = String(clock.rows[0]!.day);
  await pg.db.execute(sql`INSERT INTO auctions.item_variants (item_id, suffix_id) VALUES (${itemId}, 0), (${itemId}, 77), (${otherItemId}, 0)`);
});

beforeEach(async () => {
  await pg.db.execute(sql`TRUNCATE auctions.api_snapshots, auctions.scans CASCADE`);
});

afterAll(async () => {
  await pg?.stop();
});

describe("daily item history", () => {
  it("keeps each source separate and uses the last observation even when it has no buyout", async () => {
    await api(at(-2), 110);
    await api(at(0, "01:00:00.000"), 120);
    await api(at(0, "21:00:00.000"), null);
    await api(at(0, "22:00:00.000"), 999, { absent: true });
    await scan(at(-2), 210);
    await scan(at(0, "02:00:00.000"), 220);
    await scan(at(0, "20:00:00.000"), null);
    const history = await read();
    expect(history).toEqual({
      blizzard: [
        { day: day(-2), at: at(-2), min: 110, median: 120, quantity: 7, auctions: 2 },
        { day: today, at: at(0, "21:00:00.000"), min: null, median: null, quantity: 7, auctions: 2 },
      ],
      scans: [
        { day: day(-2), at: at(-2), min: 210, median: 230, quantity: 9, auctions: 3 },
        { day: today, at: at(0, "20:00:00.000"), min: null, median: null, quantity: 9, auctions: 3 },
      ],
      sample: false,
    });
  });

  it("uses UTC calendar boundaries, includes today and excludes future days", async () => {
    await api(at(-30, "23:59:59.999"), 100);
    await api(at(-29, "00:00:00.000"), 110);
    await api(at(0, "23:59:59.999"), 120);
    await api(at(1, "00:00:00.000"), 130);
    await scan(at(-365, "23:59:59.999"), 200);
    await scan(at(-364, "00:00:00.000"), 210);
    await scan(at(0, "23:59:59.999"), 220);
    await scan(at(1, "00:00:00.000"), 230);
    const history = await read();
    expect(history.blizzard.map((p) => [p.day, p.min])).toEqual([[day(-29), 110], [today, 120]]);
    expect(history.scans.map((p) => [p.day, p.min])).toEqual([[day(-364), 210], [today, 220]]);
  });

  it("groups and orders Blizzard by actual data time, using the older endpoint time or fetch fallback", async () => {
    await api(at(-1, "23:55:00.000"), 100, { commodities: at(0, "00:05:00.000") });
    await api(at(-1, "23:56:00.000"), 110);
    await api(at(-1, "23:40:00.000"), 120);
    await api(null, 130, { fetched: at(0, "00:01:00.000") });
    const points = (await read()).blizzard;
    expect(points.map((p) => [p.day, p.at, p.min])).toEqual([
      [day(-1), at(-1, "23:56:00.000"), 110],
      [today, at(0, "00:01:00.000"), 130],
    ]);
  });

  it("only serves retained live API rows even before purge", async () => {
    await api(at(-1), 100, { expired: true });
    await api(at(0), 110);
    expect((await read()).blizzard.map((p) => p.min)).toEqual([110]);
  });

  it("filters suffix, market and item independently, leaving missing days missing", async () => {
    await api(at(-3), 100);
    await api(at(-2), 200, { suffix: 77 });
    await api(at(-1), 300, { market: otherMarketId });
    await api(at(0), 400, { item: otherItemId });
    await scan(at(-3), 110);
    await scan(at(-2), 210, { suffix: 77 });
    await scan(at(-1), 310, { market: otherMarketId });
    await scan(at(0), 410, { item: otherItemId });
    expect((await read()).blizzard.map((p) => p.min)).toEqual([100]);
    expect((await read()).scans.map((p) => p.min)).toEqual([110]);
    expect((await read(77)).blizzard.map((p) => p.min)).toEqual([200]);
    expect((await read(77)).scans.map((p) => p.min)).toEqual([210]);
    expect((await read(0, otherMarketId)).blizzard.map((p) => p.min)).toEqual([300]);
    expect((await read(0, marketId, otherItemId)).scans.map((p) => p.min)).toEqual([410]);
  });

  it("uses the latest complete upload each day and never fills gaps with seed or partial scans", async () => {
    await scan(at(-2), 1, { source: "seed" });
    await scan(at(-1, "01:00:00.000"), 100);
    await scan(at(-1, "02:00:00.000"), 110);
    await scan(at(-1, "03:00:00.000"), 120, { complete: false });
    await scan(at(0), 130, { complete: false });
    expect(await read()).toMatchObject({ scans: [{ day: day(-1), min: 110 }], sample: false });
  });

  it("labels a seed-only demonstration and suppresses it for partial-only or older relevant uploads", async () => {
    await scan(at(-1), 100, { source: "seed" });
    await scan(at(-2), 200, { suffix: 77 });
    await scan(at(-3), 300, { market: otherMarketId });
    await scan(at(-4), 400, { item: otherItemId });
    expect(await read()).toMatchObject({ scans: [{ day: day(-1), min: 100 }], sample: true });
    await scan(at(0), 120, { complete: false });
    expect(await read()).toEqual({ blizzard: [], scans: [], sample: false });
    await pg.db.execute(sql`DELETE FROM auctions.scans WHERE market_id = ${marketId} AND scanned_at = ${at(0)}::timestamptz`);
    await scan(at(-400), 130);
    expect(await read()).toEqual({ blizzard: [], scans: [], sample: false });
  });

  it("aggregates a busy day before limiting, so older calendar days remain", async () => {
    await api(at(-29), 90);
    await scan(at(-364), 190);
    await pg.db.execute(sql`
      WITH snapshots AS (
        INSERT INTO auctions.api_snapshots (market_id, fetched_at, expires_at, auctions_modified_at)
        SELECT ${marketId}, now() - interval '10 minutes' + n * interval '1 millisecond', now() + interval '1 day',
               ${at(0, "00:00:00.000")}::timestamptz + n * interval '1 second'
          FROM generate_series(1, 600) n RETURNING *
      )
      INSERT INTO auctions.api_item_prices
        (snapshot_id, market_id, fetched_at, expires_at, item_id, suffix_id, auctions, quantity, min_unit_buyout)
      SELECT id, market_id, fetched_at, expires_at, ${itemId}, 0, 1, 1, 100 FROM snapshots`);
    await pg.db.execute(sql`
      WITH scans AS (
        INSERT INTO auctions.scans (market_id, scanned_at, source)
        SELECT ${marketId}, ${at(0, "00:00:00.000")}::timestamptz + n * interval '1 second', 'upload'
          FROM generate_series(1, 600) n RETURNING *
      )
      INSERT INTO auctions.scan_item_summaries
        (scan_id, market_id, scanned_at, item_id, suffix_id, auctions, quantity, min_unit_buyout)
      SELECT id, market_id, scanned_at, ${itemId}, 0, 1, 1, 200 FROM scans`);
    const history = await read();
    expect(history.blizzard.map((p) => p.day)).toEqual([day(-29), today]);
    expect(history.scans.map((p) => p.day)).toEqual([day(-364), today]);
    expect(history.blizzard[1]!.at).toBe(at(0, "00:10:00.000"));
    expect(history.scans[1]!.at).toBe(at(0, "00:10:00.000"));
  });

  it("returns empty bounded series for an unknown variant and invalid dates or identifiers", async () => {
    expect(await read(999)).toEqual({ blizzard: [], scans: [], sample: false });
    for (const invalid of [{ today: "2026-02-30" }, { today: "bad" }, { itemId: -1 }, { marketId: Infinity }, { suffixId: 2 ** 40 }]) {
      expect(await getDailyItemHistory(pg.db, { marketId, itemId, suffixId: 0, today, ...invalid })).toEqual({ blizzard: [], scans: [], sample: false });
    }
  });
});
