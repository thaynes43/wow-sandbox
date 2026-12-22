import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { startTestPostgres, type TestPostgres } from "@wow/db/testing";
import { purgeExpiredApiData } from "./queries.js";

// The rules the database itself enforces (migration 0003, ADR-001):
//   * Blizzard API rows expire no later than 30 days after fetch, measured both
//     from fetched_at and from the clock; the purge deletes rows past expiry and
//     readers never see them even before it runs.
//   * API data has no way into the permanent tables.
//   * Prices are positive integers in copper.

let pg: TestPostgres;
let marketId: number;

async function rejects(statement: ReturnType<typeof sql>, pattern: RegExp): Promise<void> {
  const error = await pg.db.execute(statement).then(
    () => null,
    (e: unknown) => e,
  );
  expect(error, "statement should have been rejected").toBeInstanceOf(Error);
  const err = error as Error & { cause?: { message?: string } };
  expect(`${err.message} ${err.cause?.message ?? ""}`).toMatch(pattern);
}

async function snapshot(fetched: string, expires: string): Promise<number> {
  const result = await pg.db.execute(sql`
    INSERT INTO auctions.api_snapshots (market_id, fetched_at, expires_at)
    VALUES (${marketId}, now() + ${fetched}::interval, now() + ${expires}::interval)
    RETURNING id`);
  return Number(result.rows[0]!.id);
}

async function price(snapshotId: number, itemId: number): Promise<void> {
  await pg.db.execute(sql`
    INSERT INTO auctions.api_item_prices
      (snapshot_id, market_id, fetched_at, expires_at, item_id, auctions, quantity, min_unit_buyout)
    SELECT id, market_id, fetched_at, expires_at, ${itemId}, 2, 5, 120 FROM auctions.api_snapshots WHERE id = ${snapshotId}`);
}

beforeAll(async () => {
  pg = await startTestPostgres();
  const result = await pg.db.execute(sql`
    INSERT INTO auctions.markets (region, ruleset, faction) VALUES ('us', 'normal', 'alliance') RETURNING id`);
  marketId = Number(result.rows[0]!.id);
  await pg.db.execute(sql`INSERT INTO auctions.items (id, name, quality) VALUES (2589, 'Linen Cloth', 1)`);
  await pg.db.execute(sql`INSERT INTO auctions.item_variants (item_id, suffix_id) VALUES (2589, 0)`);
});

afterAll(async () => {
  await pg?.stop();
});

beforeEach(async () => {
  await pg.db.execute(sql`TRUNCATE auctions.api_snapshots, auctions.api_item_prices, auctions.scans CASCADE`);
});

describe("API data expiry", () => {
  it("accepts an expiry up to 30 days after fetch", async () => {
    const id = await snapshot("0 seconds", "30 days");
    await price(id, 2589);
    const rows = await pg.db.execute(sql`SELECT count(*)::int AS n FROM auctions.api_item_prices`);
    expect(rows.rows[0]!.n).toBe(1);
  });

  it("rejects an expiry more than 30 days after fetch", async () => {
    await rejects(
      sql`INSERT INTO auctions.api_snapshots (market_id, fetched_at, expires_at)
          VALUES (${marketId}, now(), now() + interval '30 days 1 second')`,
      /expire within 30 days/,
    );
    // Within 30 days of now, but 31 days after the fetch: the CHECK refuses it.
    await rejects(
      sql`INSERT INTO auctions.api_snapshots (market_id, fetched_at, expires_at)
          VALUES (${marketId}, now() - interval '10 days', now() + interval '21 days')`,
      /api_snapshots_expiry_window/,
    );
    const id = await snapshot("0 seconds", "1 day");
    await rejects(
      sql`INSERT INTO auctions.api_item_prices
            (snapshot_id, market_id, fetched_at, expires_at, item_id, auctions, quantity)
          SELECT id, market_id, fetched_at - interval '10 days', expires_at + interval '20 days', 2589, 1, 1
            FROM auctions.api_snapshots WHERE id = ${id}`,
      /api_item_prices_expiry_window/,
    );
  });

  it("rejects an expiry at or before the fetch", async () => {
    await rejects(
      sql`INSERT INTO auctions.api_snapshots (market_id, fetched_at, expires_at) VALUES (${marketId}, now(), now())`,
      /api_snapshots_expiry_window/,
    );
  });

  it("rejects a future-dated fetch that would stretch the expiry past 30 days from now", async () => {
    await rejects(
      sql`INSERT INTO auctions.api_snapshots (market_id, fetched_at, expires_at)
          VALUES (${marketId}, now() + interval '10 days', now() + interval '35 days')`,
      /fetched in the future|expire within 30 days/,
    );
  });

  it("rejects extending an existing row past 30 days", async () => {
    const id = await snapshot("-1 day", "1 day");
    await rejects(
      sql`UPDATE auctions.api_snapshots SET expires_at = now() + interval '40 days' WHERE id = ${id}`,
      /expiry_window|expire within 30 days|only move earlier/,
    );
  });

  it("rejects re-stamping an old row to keep it another 30 days", async () => {
    const id = await snapshot("-29 days", "1 day");
    await price(id, 2589);
    await rejects(
      sql`UPDATE auctions.api_snapshots SET fetched_at = now(), expires_at = now() + interval '30 days' WHERE id = ${id}`,
      /re-dated/,
    );
    await rejects(
      sql`UPDATE auctions.api_item_prices SET fetched_at = now(), expires_at = now() + interval '30 days' WHERE snapshot_id = ${id}`,
      /re-dated|foreign key/,
    );
    await rejects(
      sql`UPDATE auctions.api_snapshots SET expires_at = expires_at + interval '1 hour' WHERE id = ${id}`,
      /only move earlier/,
    );
  });

  it("allows moving an expiry earlier, and the price rows follow", async () => {
    const id = await snapshot("-2 days", "5 days");
    await price(id, 2589);
    await pg.db.execute(sql`UPDATE auctions.api_snapshots SET expires_at = now() + interval '1 day' WHERE id = ${id}`);
    const rows = await pg.db.execute(sql`
      SELECT (p.expires_at = s.expires_at) AS same FROM auctions.api_item_prices p
        JOIN auctions.api_snapshots s ON s.id = p.snapshot_id WHERE s.id = ${id}`);
    expect(rows.rows[0]!.same).toBe(true);
  });

  it("keeps a price row's expiry equal to its snapshot's", async () => {
    const id = await snapshot("0 seconds", "10 days");
    await rejects(
      sql`INSERT INTO auctions.api_item_prices
            (snapshot_id, market_id, fetched_at, expires_at, item_id, auctions, quantity)
          SELECT id, market_id, fetched_at, expires_at + interval '1 day', 2589, 1, 1
            FROM auctions.api_snapshots WHERE id = ${id}`,
      /foreign key/,
    );
  });

  it("purges rows past expiry, keeps live ones, and hides expired rows before the purge", async () => {
    const expired = await snapshot("-31 days", "-1 day");
    await price(expired, 2589);
    await price(expired, 2592);
    const live = await snapshot("-1 day", "29 days");
    await price(live, 2589);

    const visible = await pg.db.execute(sql`SELECT snapshot_id FROM auctions.live_api_item_prices`);
    expect(visible.rows.map((r) => Number(r.snapshot_id))).toEqual([live]);

    expect(await purgeExpiredApiData(pg.db)).toEqual({ snapshots: 1, itemPrices: 2, itemNames: 0, priceLevels: 0 });
    const left = await pg.db.execute(sql`SELECT snapshot_id FROM auctions.api_item_prices`);
    expect(left.rows.map((r) => Number(r.snapshot_id))).toEqual([live]);
    const snaps = await pg.db.execute(sql`SELECT id FROM auctions.api_snapshots`);
    expect(snaps.rows.map((r) => Number(r.id))).toEqual([live]);

    expect(await purgeExpiredApiData(pg.db)).toEqual({ snapshots: 0, itemPrices: 0, itemNames: 0, priceLevels: 0 });
  });
});

describe("API item names and price levels follow the same expiry rules", () => {
  it("rejects a name or a level kept more than 30 days, and re-dating either", async () => {
    await rejects(
      sql`INSERT INTO auctions.api_item_names (item_id, found, name, fetched_at, expires_at)
          VALUES (900001, true, 'Made-up Cloth', now(), now() + interval '31 days')`,
      /expire within 30 days|expiry_window/,
    );
    await pg.db.execute(sql`
      INSERT INTO auctions.api_item_names (item_id, found, name, fetched_at, expires_at)
      VALUES (900001, true, 'Made-up Cloth', now() - interval '20 days', now() + interval '9 days')`);
    await rejects(
      sql`UPDATE auctions.api_item_names SET fetched_at = now(), expires_at = now() + interval '29 days' WHERE item_id = 900001`,
      /re-dated/,
    );
    await rejects(
      sql`INSERT INTO auctions.api_item_names (item_id, found, name, fetched_at, expires_at)
          VALUES (900002, false, 'A name for a missing item', now(), now() + interval '1 day')`,
      /check/,
    );

    const id = await snapshot("0 seconds", "10 days");
    await rejects(
      sql`INSERT INTO auctions.api_price_levels (snapshot_id, market_id, fetched_at, expires_at, item_id, unit_price, quantity)
          SELECT id, market_id, fetched_at, expires_at + interval '1 day', 2589, 100, 1 FROM auctions.api_snapshots WHERE id = ${id}`,
      /foreign key/,
    );
    await pg.db.execute(sql`
      INSERT INTO auctions.api_price_levels (snapshot_id, market_id, fetched_at, expires_at, item_id, unit_price, quantity)
      SELECT id, market_id, fetched_at, expires_at, 2589, 100, 1 FROM auctions.api_snapshots WHERE id = ${id}`);
    await rejects(
      sql`UPDATE auctions.api_price_levels SET expires_at = expires_at + interval '1 hour' WHERE snapshot_id = ${id}`,
      /only move earlier|foreign key/,
    );
    await pg.db.execute(sql`DELETE FROM auctions.api_item_names`);
  });

  it("hides expired names and purges them", async () => {
    await pg.db.execute(sql`
      INSERT INTO auctions.api_item_names (item_id, found, name, fetched_at, expires_at)
      VALUES (900003, true, 'Old Made-up Ore', now() - interval '31 days', now() - interval '1 day'),
             (900004, true, 'New Made-up Ore', now(), now() + interval '29 days')`);
    const live = await pg.db.execute(sql`SELECT item_id FROM auctions.live_api_item_names`);
    expect(live.rows.map((r) => r.item_id)).toEqual([900004]);
    expect((await purgeExpiredApiData(pg.db)).itemNames).toBe(1);
    await pg.db.execute(sql`DELETE FROM auctions.api_item_names`);
  });
});

describe("item details live and die with the name", () => {
  it("rejects details without a version, for an item Blizzard does not have, or too large, and a category without details", async () => {
    const insert = (columns: string, values: ReturnType<typeof sql>) =>
      sql`INSERT INTO auctions.api_item_names (item_id, found, name, fetched_at, expires_at, ${sql.raw(columns)})
          VALUES (900010, true, 'Made-up Boots', now(), now() + interval '1 day', ${values})`;
    await rejects(insert("details", sql`'{}'`), /details_whole/);
    await rejects(insert("details, details_version", sql`'[]', 1`), /details_bounded/);
    await rejects(insert("details, details_version", sql`jsonb_build_object('name', repeat('x', 100001)), 1`), /details_bounded/);
    await rejects(insert("item_class_id", sql`4`), /category_with_details/);
    await rejects(
      sql`INSERT INTO auctions.api_item_names (item_id, found, fetched_at, expires_at, details, details_version)
          VALUES (900010, false, now(), now() + interval '1 day', '{}', 1)`,
      /details_found/,
    );
  });
});

describe("permanent history takes no API data", () => {
  it("keeps scan price levels to scans: they need a scan, and an API snapshot is not one", async () => {
    await snapshot("0 seconds", "1 day");
    // No scan exists at all, so no snapshot id can pass for one.
    const scans = await pg.db.execute(sql`SELECT count(*)::int AS n FROM auctions.scans`);
    expect(scans.rows[0]!.n).toBe(0);
    const ids = await pg.db.execute(sql`SELECT id FROM auctions.api_snapshots`);
    for (const row of ids.rows) {
      await rejects(
        sql`INSERT INTO auctions.scan_price_levels (scan_id, item_id, suffix_id, unit_price, quantity) VALUES (${Number(row.id)}, 2589, 0, 100, 1)`,
        /foreign key/,
      );
    }
    const refs = await pg.db.execute(sql`
      SELECT confrelid::regclass::text AS target FROM pg_constraint
       WHERE conrelid = 'auctions.scan_price_levels'::regclass AND contype = 'f' ORDER BY 1`);
    expect(refs.rows.map((r) => r.target)).toEqual(["auctions.item_variants", "auctions.scans"]);
  });

  it("has no API source for scans", async () => {
    await rejects(
      sql`INSERT INTO auctions.scans (market_id, scanned_at, source) VALUES (${marketId}, now(), 'api')`,
      /scans_source_check/,
    );
  });

  it("cannot attach a summary to an API snapshot", async () => {
    const id = await snapshot("0 seconds", "1 day");
    await rejects(
      sql`INSERT INTO auctions.scan_item_summaries
            (scan_id, market_id, scanned_at, item_id, suffix_id, auctions, quantity, min_unit_buyout)
          SELECT id, market_id, fetched_at, 2589, 0, 1, 1, 100 FROM auctions.api_snapshots WHERE id = ${id}`,
      /foreign key/,
    );
  });
});

describe("prices", () => {
  async function scan(): Promise<{ id: number; at: string }> {
    const result = await pg.db.execute(sql`
      INSERT INTO auctions.scans (market_id, scanned_at, source) VALUES (${marketId}, now() - interval '1 hour', 'upload')
      RETURNING id, scanned_at::text AS at`);
    return { id: Number(result.rows[0]!.id), at: String(result.rows[0]!.at) };
  }

  it("rejects non-positive prices and a median below the minimum", async () => {
    const s = await scan();
    await rejects(
      sql`INSERT INTO auctions.scan_item_summaries
            (scan_id, market_id, scanned_at, item_id, suffix_id, auctions, quantity, min_unit_buyout)
          VALUES (${s.id}, ${marketId}, ${s.at}::timestamptz, 2589, 0, 1, 1, 0)`,
      /min_unit_buyout_check/,
    );
    await rejects(
      sql`INSERT INTO auctions.scan_item_summaries
            (scan_id, market_id, scanned_at, item_id, suffix_id, auctions, quantity, min_unit_buyout, median_unit_buyout)
          VALUES (${s.id}, ${marketId}, ${s.at}::timestamptz, 2589, 0, 1, 1, 200, 100)`,
      /check/,
    );
  });

  it("rejects a summary for an unknown variant and a scan in the future", async () => {
    const s = await scan();
    await rejects(
      sql`INSERT INTO auctions.scan_item_summaries
            (scan_id, market_id, scanned_at, item_id, suffix_id, auctions, quantity, min_unit_buyout)
          VALUES (${s.id}, ${marketId}, ${s.at}::timestamptz, 2589, 77, 1, 1, 100)`,
      /foreign key/,
    );
    await rejects(
      sql`INSERT INTO auctions.scans (market_id, scanned_at, source) VALUES (${marketId}, now() + interval '1 day', 'upload')`,
      /check/,
    );
  });
});
