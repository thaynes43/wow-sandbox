import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { startTestPostgres, type TestPostgres } from "./testing/embedded-pg.js";
import { migrate } from "./scripts/migrate.js";

let pg: TestPostgres;

beforeAll(async () => {
  pg = await startTestPostgres({ migrate: false });
});

afterAll(async () => {
  await pg?.stop();
});

describe("migrate", () => {
  it("applies every migration once and is idempotent", async () => {
    const first = await migrate(pg.url);
    expect(first.applied).toEqual([
      "0001_identity.sql",
      "0002_oauth.sql",
      "0003_auctions.sql",
      "0004_blizzard_feed.sql",
      "0005_item_details.sql",
      "0006_auction_browser.sql",
      "0008_export_uploads.sql",
      "0009_crafting_professions.sql",
    ]);
    const second = await migrate(pg.url);
    expect(second.applied).toEqual([]);
  });

  it("keeps each section's tables in its own schema", async () => {
    const rows = await pg.db.execute(sql`
      SELECT table_schema, table_name FROM information_schema.tables
       WHERE table_schema IN ('public', 'auctions', 'crafting') AND table_type = 'BASE TABLE'
       ORDER BY 1, 2`);
    const bySchema = (schema: string) => rows.rows.filter((r) => r.table_schema === schema).map((r) => r.table_name);
    expect(bySchema("auctions")).toEqual([
      "api_item_names",
      "api_item_prices",
      "api_item_totals",
      "api_price_levels",
      "api_snapshots",
      "item_variants",
      "items",
      "markets",
      "name_reports",
      "scan_item_summaries",
      "scan_price_levels",
      "scans",
      "uploads",
    ]);
    expect(bySchema("crafting")).toEqual(["known_recipes", "professions"]);
    expect(bySchema("public").some((name) => /scan|profession|recipe/.test(String(name)))).toBe(false);
  });
});
