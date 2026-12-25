import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { sql } from "drizzle-orm";
import { startTestPostgres, type TestPostgres } from "./testing/embedded-pg.js";
import { migrate } from "./scripts/migrate.js";
import { formatReference, parseReference, readReference } from "./reference.js";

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
      "0010_deals_and_watchlist.sql",
      "0011_game_items.sql",
      "0012_alerts.sql",
      "0013_oauth_client_use.sql",
      "0014_gear.sql",
      "0015_upload_pcs.sql",
    ]);
    expect(first.loaded).toEqual(["auctions.game_item_categories.tsv", "auctions.game_items.tsv", "auctions.game_suffixes.tsv", "gear.game_enchants.tsv"]);
    const second = await migrate(pg.url);
    expect(second).toEqual({ applied: [], loaded: [] });
  });

  it("keeps each section's tables in its own schema", async () => {
    const rows = await pg.db.execute(sql`
      SELECT table_schema, table_name FROM information_schema.tables
       WHERE table_schema IN ('public', 'auctions', 'crafting', 'gear') AND table_type = 'BASE TABLE'
       ORDER BY 1, 2`);
    const bySchema = (schema: string) => rows.rows.filter((r) => r.table_schema === schema).map((r) => r.table_name);
    expect(bySchema("auctions")).toEqual([
      "api_deals",
      "api_item_names",
      "api_item_prices",
      "api_item_totals",
      "api_price_levels",
      "api_snapshots",
      "api_watch_alerted",
      "api_watch_seen",
      "game_item_categories",
      "game_items",
      "game_suffixes",
      "item_variants",
      "items",
      "markets",
      "name_reports",
      "scan_item_summaries",
      "scan_price_levels",
      "scans",
      "uploads",
      "watches",
    ]);
    expect(bySchema("crafting")).toEqual(["known_recipes", "professions"]);
    expect(bySchema("gear")).toEqual(["accounts", "characters", "containers", "game_enchants", "items", "parts", "sets", "specs", "uploads"]);
    expect(bySchema("public").some((name) => /scan|profession|recipe|character/.test(String(name)))).toBe(false);
  });
});

describe("reference data", () => {
  let dir: string;
  const load = async () => (await migrate(pg.url, { reference: pathToFileURL(`${dir}/`) })).loaded;
  const write = (rows: string[]) => writeFileSync(join(dir, "public.test_things.tsv"), ["# where it is from", "id\tname\tlevel\tworn", ...rows, ""].join("\n"));
  const things = async () => (await pg.db.execute(sql`SELECT * FROM test_things ORDER BY id`)).rows;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "wow-reference-"));
    await pg.db.execute(sql`CREATE TABLE test_things (id integer PRIMARY KEY, name text, level smallint CHECK (level >= 0), worn boolean NOT NULL DEFAULT false)`);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("fills a table from its file, types and empty fields included, and only when the file changed", async () => {
    write(["1\tO'Brien's \"Boot\" \\n\t5\ttrue", "2\t\t\tfalse"]);
    expect(await load()).toEqual(["public.test_things.tsv"]);
    expect(await things()).toEqual([
      { id: 1, name: "O'Brien's \"Boot\" \\n", level: 5, worn: true },
      { id: 2, name: null, level: null, worn: false },
    ]);
    expect(await load()).toEqual([]);
    write(["2\tHat\t\tfalse", "3\tCape\t1\tfalse"]);
    expect(await load()).toEqual(["public.test_things.tsv"]);
    expect((await things()).map((t) => t.name)).toEqual(["Hat", "Cape"]);
  });

  it("keeps the old rows when a file is wrong, and tries again next time", async () => {
    write(["2\tHat\t-1\tfalse"]);
    await expect(load()).rejects.toThrow(/public\.test_things\.tsv failed.*check constraint/);
    write(["2\tHat"]);
    await expect(load()).rejects.toThrow(/row 1: 2 fields for 4 columns/);
    expect((await things()).map((t) => t.name)).toEqual(["Hat", "Cape"]);
    write(["2\tHat\t1\tfalse"]);
    expect(await load()).toEqual(["public.test_things.tsv"]);
  });

  it("refuses a field that would break the file", () => {
    const columns = ["id", "name"];
    expect(parseReference(formatReference(["about"], { columns, rows: [[1, null], [2, "x"]] }))).toEqual({ columns, rows: [["1", null], ["2", "x"]] });
    expect(() => formatReference([], { columns, rows: [[1, "a\tb"]] })).toThrow(/tab/);
    expect(() => formatReference([], { columns: ["name"], rows: [["#1"]] })).toThrow(/start with/);
  });

  it("has every item's category in the category list, and says where each name is from", async () => {
    const categories = new Set((await readReference("auctions.game_item_categories")).rows.map((r) => `${r[0]}.${r[2]}`));
    const { columns, rows } = await readReference("auctions.game_items");
    const at = Object.fromEntries(columns.map((c, i) => [c, i]));
    expect(rows.length).toBeGreaterThan(30_000);
    expect([...new Set(rows.map((r) => `${r[at.class_id!]}.${r[at.subclass_id!]}`))].filter((c) => !categories.has(c))).toEqual([]);
    expect(rows.filter((r) => (r[at.name!] === null) !== (r[at.named_by!] === null))).toEqual([]);
  });
});
