import { cpSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import { migrate } from "@wow/db/migrate";
import { startTestPostgres, type TestPostgres } from "@wow/db/testing";
import { browseAuctions } from "./query.js";

// Migration 0006 on a database that already holds snapshots, as production
// does: the newest one is browsable at once, not after the next feed run.

let pg: TestPostgres;
let before: string;

beforeAll(async () => {
  pg = await startTestPostgres({ migrate: false });
  const all = fileURLToPath(new URL("../../../db/migrations/", import.meta.url));
  before = mkdtempSync(join(tmpdir(), "wow-migrations-"));
  // Every other one has run there, later numbers included.
  for (const file of readdirSync(all).filter((name) => name !== "0006_auction_browser.sql")) cpSync(join(all, file), join(before, file));
  await migrate(pg.url, { migrationsDir: pathToFileURL(`${before}/`), reference: false });
  await pg.db.execute("INSERT INTO auctions.markets (region, ruleset, faction) VALUES ('us', 'normal', 'alliance')");
  for (const hoursAgo of [24, 1]) {
    await pg.db.execute(`
      WITH snap AS (
        INSERT INTO auctions.api_snapshots (market_id, fetched_at, expires_at, house_id)
        SELECT id, now() - interval '${hoursAgo} hours', now() + interval '20 days', 4001 FROM auctions.markets
        RETURNING id, market_id, fetched_at, expires_at)
      , prices AS (
        INSERT INTO auctions.api_item_prices
          (snapshot_id, market_id, fetched_at, expires_at, item_id, suffix_id, auctions, quantity, min_unit_buyout, median_unit_buyout)
        SELECT snap.*, v.* FROM snap, (VALUES (900001, 0, 9, 90, 10, 12), (900002, 7001, 6, 6, 500, 600), (900002, 7002, 3, 3, 50, 50)) v)
      INSERT INTO auctions.api_price_levels (snapshot_id, market_id, fetched_at, expires_at, item_id, suffix_id, unit_price, quantity)
      SELECT snap.*, v.* FROM snap, (VALUES (900002, 7001, 500, 2), (900002, 7001, 600, 4), (900002, 7002, 50, 3)) v`);
  }
});

afterAll(async () => {
  await pg?.stop();
  rmSync(before, { recursive: true, force: true });
});

it("lists the newest snapshot right after the migration, without a change it cannot know", async () => {
  expect((await migrate(pg.url, { reference: false })).applied).toEqual(["0006_auction_browser.sql"]);
  const result = await browseAuctions(pg.db, { marketId: 1, sort: { by: "listed", descending: true } });
  expect(result).toMatchObject({ total: 2, comparison: null });
  expect(result!.rows.map((r) => [r.itemId, r.variants, r.quantity, r.minUnitBuyout, r.medianUnitBuyout, r.change, r.gap])).toEqual([
    [900001, 1, 90, 10, 12, null, null],
    [900002, 2, 9, 50, 500, null, null],
  ]);
});
