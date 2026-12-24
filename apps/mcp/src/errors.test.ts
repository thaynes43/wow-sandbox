import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EXPORT_LIMITS, markets, seedSampleData, WATCH_LIMITS } from "@wow/auctions";
import { writeListings } from "@wow/auctions/testing/market";
import { startTestMcp, type RawResult, type TestMcp } from "./testing/server.js";
import { ERROR_REASONS, fail, type Problem } from "./tools/errors.js";

// Why a call failed (ADR-013), in the raw results of the real endpoint.

let mcp: TestMcp;
let reader: string;
let personal: string;
let tools: Map<string, string[]>;

beforeAll(async () => {
  mcp = await startTestMcp();
  await seedSampleData(mcp.pg.db);
  await mcp.pg.db.insert(markets).values({ region: "us", ruleset: "hardcore", faction: "alliance" });
  reader = await mcp.token();
  personal = await mcp.token("read personal");
  const { result } = await mcp.rpc(reader, "tools/list");
  const listed = (result as { tools: { name: string; inputSchema: { properties?: Record<string, unknown> } }[] }).tools;
  tools = new Map(listed.map((t) => [t.name, Object.keys(t.inputSchema.properties ?? {})]));
});
afterAll(() => mcp?.stop());

/** The problem in a failed result, the same in each place a client may look. */
function problemOf(result: RawResult): Problem {
  expect(result.isError).toBe(true);
  const { error } = result.structuredContent as { error: Problem };
  expect(result.content.map((c) => c.type)).toEqual(["text", "text"]);
  expect(result.content[0]!.text).toBe(error.message);
  expect(JSON.parse(result.content[1]!.text)).toEqual(result.structuredContent);
  expect(Object.keys(ERROR_REASONS)).toContain(error.reason);
  return error;
}

describe("a failed call", () => {
  it("tells an unknown item from missing professions, the two cases of GitHub issue 18", async () => {
    const item = await mcp.call(reader, "auctions_get_item_price", { itemId: 99_999_999 });
    const text = "No item with id 99999999. Use auctions_search_items to find one.";
    const error = { reason: "not_found", message: text, fields: ["itemId"], useTool: "auctions_search_items" };
    expect(item).toEqual({ isError: true, content: [{ type: "text", text }, { type: "text", text: JSON.stringify({ error }) }], structuredContent: { error } });

    expect(problemOf(await mcp.call(reader, "crafting_recommend", { mode: "buy_all" }))).toEqual({
      reason: "missing_input",
      message: expect.stringMatching(/^No professions saved\. Ask the user .*\/crafting\.$/),
      fields: ["professions"],
    });
  });

  it("is not what a search without matches gives", async () => {
    for (const [name, args, list] of [
      ["auctions_search_items", { query: "no such item" }, "items"],
      ["crafting_search_recipes", { query: "no such recipe" }, "recipes"],
      ["favor_list_rewards", { query: "no such reward" }, "rewards"],
    ] as const) {
      const result = await mcp.call(reader, name, args);
      expect(result.isError, name).toBeUndefined();
      expect(result.structuredContent, name).toBeUndefined();
      expect(result.content, name).toHaveLength(1);
      expect(JSON.parse(result.content[0]!.text)[list], name).toEqual([]);
    }
  });

  const nowhere = { market: "eu-pvp-horde" };
  const unknownMarket: Partial<Problem> = { reason: "not_found", fields: ["market"], useTool: "auctions_list_markets" };
  const unknownItem: Partial<Problem> = { reason: "not_found", fields: ["itemId"], useTool: "auctions_search_items" };
  const watchId = "00000000-0000-4000-8000-000000000000";
  const mining = { profession: "Mining", skill: 10 };
  const cases: [tool: string, args: Record<string, unknown>, expected: Partial<Problem>, scope?: "personal"][] = [
    ["auctions_browse", nowhere, unknownMarket],
    ["auctions_find_deals", nowhere, unknownMarket],
    ["auctions_search_items", { query: "cloth", ...nowhere }, unknownMarket],
    ["auctions_get_item_price", { itemId: 2589, ...nowhere }, unknownMarket],
    ["auctions_get_item_history", { itemId: 2589, ...nowhere }, unknownMarket],
    ["auctions_get_item_records", { itemId: 2589, ...nowhere }, unknownMarket],
    ["auctions_get_watchlist", nowhere, unknownMarket],
    ["auctions_price_quantity", { items: [{ item: 2589, quantity: 5 }], ...nowhere }, unknownMarket],
    ["auctions_watch_item", { itemId: 2589, ...nowhere }, unknownMarket, "personal"],
    ["favor_plan", { favor: 10, ...nowhere }, unknownMarket],
    ["crafting_margins", { profession: "Tailoring", ...nowhere }, unknownMarket],
    ["crafting_price_recipe", { recipeId: 18402, ...nowhere }, unknownMarket],
    ["crafting_recommend", { mode: "buy_all", professions: [mining], ...nowhere }, unknownMarket],
    ["auctions_get_item_history", { itemId: 424_242 }, unknownItem],
    ["auctions_get_item_records", { itemId: 424_242 }, unknownItem],
    ["auctions_watch_item", { itemId: 424_242 }, unknownItem, "personal"],
    ["auctions_watch_item", { itemId: 424_242, suffixId: 7 }, { ...unknownItem, fields: ["itemId", "suffixId"] }, "personal"],
    ["auctions_unwatch_item", { watchId }, { reason: "not_found", fields: ["watchId"], useTool: "auctions_get_watchlist" }, "personal"],
    ["auctions_get_upload", { uploadId: watchId }, { reason: "not_found", fields: ["uploadId"], useTool: "auctions_get_upload" }],
    ["favor_plan", { rewards: [{ itemId: 1 }] }, { reason: "not_found", fields: ["rewards"], useTool: "favor_list_rewards" }],
    ["favor_plan", { favor: 10, owned: [{ itemId: 1, quantity: 1 }] }, { reason: "not_found", fields: ["owned"], useTool: "favor_list_crates" }],
    ["crafting_price_recipe", { recipeId: 1 }, { reason: "not_found", fields: ["recipeId"], useTool: "crafting_search_recipes" }],
    ["crafting_set_my_professions", { addRecipes: [1] }, { reason: "not_found", fields: ["addRecipes"], useTool: "crafting_search_recipes" }, "personal"],
    ["crafting_set_my_professions", { professions: [mining, mining] }, { reason: "invalid_input", fields: ["professions"] }, "personal"],
    ["crafting_recommend", { mode: "buy_all", professions: [mining, mining] }, { reason: "invalid_input", fields: ["professions"] }],
    ["auctions_browse", {}, { reason: "no_data", fields: ["market"], useTool: "auctions_search_items" }],
    ["auctions_find_deals", {}, { reason: "no_data", fields: ["market"], useTool: "auctions_list_markets" }],
    ["auctions_price_quantity", { items: [{ item: 2589, quantity: 5 }], market: "us-hardcore-alliance" }, { reason: "no_data", fields: ["market"], useTool: "auctions_list_markets" }],
    ["auctions_watch_item", { itemId: 2589 }, { reason: "not_allowed" }],
    ["auctions_unwatch_item", { watchId }, { reason: "not_allowed" }],
    ["auctions_mark_watchlist_seen", { seenKeys: ["old"] }, { reason: "not_allowed" }],
    ["auctions_mark_watchlist_seen", { seenKeys: ["old"] }, { reason: "outdated", fields: ["seenKeys"], useTool: "auctions_get_watchlist" }, "personal"],
    ["crafting_set_my_professions", { professions: [] }, { reason: "not_allowed", useTool: "crafting_recommend" }],
    ["auctions_create_upload_link", { market: "us-normal-alliance" }, { reason: "not_allowed" }],
    ["gear_get_spec_gear", {}, { reason: "no_data", useTool: "gear_create_upload_link" }],
    ["gear_list_items", { character: "Nobody" }, { reason: "no_data", useTool: "gear_create_upload_link" }],
    ["gear_get_upload", { uploadId: watchId }, { reason: "not_found", fields: ["uploadId"], useTool: "gear_get_upload" }],
    ["gear_create_upload_link", {}, { reason: "not_allowed" }],
    ["gear_save_choices", { mainSpec: "primary" }, { reason: "not_allowed" }],
  ];
  it.each(cases)("%s %j: %j", async (name, args, expected, scope) => {
    const { message, ...rest } = problemOf(await mcp.call(scope ? personal : reader, name, args));
    expect(rest).toEqual(expected);
    expect(message.length).toBeGreaterThan(10);
    // What it points at exists.
    for (const field of rest.fields ?? []) expect(tools.get(name)).toContain(field);
    if (rest.useTool) expect([...tools.keys()]).toContain(rest.useTool);
  });

  it("says when there is nothing to compare with and when a limit is reached", async () => {
    const market = "us-roleplay-horde";
    const at = new Date(Date.now() - 20 * 60 * 1000);
    await writeListings(mcp.pg.db, { at, market: { slug: market, region: "us", ruleset: "roleplay", rulesetId: 3, faction: "horde" }, listings: [[900_301, [100, 110, 120, 130, 140]]] });
    const why = async (name: string, args: Record<string, unknown>) => {
      const { message: _, ...rest } = problemOf(await mcp.call(personal, name, args));
      return rest;
    };
    expect(await why("auctions_browse", { market, sort: "rose_most" })).toEqual({ reason: "no_data", fields: ["sort"] });
    expect(await why("auctions_browse", { market, sort: "name", minChangePercent: 5 })).toEqual({ reason: "no_data", fields: ["minChangePercent"] });

    expect((await mcp.call(personal, "auctions_watch_item", { market, itemId: 900_301 })).isError).toBeUndefined();

    // Fill the same person's watchlist, then someone's uploads of the day.
    await mcp.pg.db.execute(`INSERT INTO auctions.watches (user_id, market_id, item_id) SELECT user_id, market_id, 910000 + n FROM auctions.watches, generate_series(1, ${WATCH_LIMITS.perPerson - 1}) n`);
    expect(await why("auctions_watch_item", { market, itemId: 2589 })).toEqual({ reason: "limit_reached", useTool: "auctions_unwatch_item" });
    const uploader = await mcp.token("read upload");
    const link = () => mcp.call(uploader, "auctions_create_upload_link", { market: "us-normal-alliance" });
    expect((await link()).isError).toBeUndefined();
    await mcp.pg.db.execute(`INSERT INTO auctions.uploads (user_id, via, market_slug, status) SELECT user_id, 'site', market_slug, 'refused' FROM auctions.uploads, generate_series(1, ${EXPORT_LIMITS.perUserPerDay - 1})`);
    expect(problemOf(await link())).toEqual({ reason: "limit_reached", message: expect.stringMatching(/uploads in 24 hours/) });
  });

  it("has a reason too when the schema turns the arguments down", async () => {
    const many = problemOf(await mcp.call(reader, "auctions_browse", { limit: 500, page: 1001, sort: "nope" }));
    expect(many).toEqual({
      reason: "invalid_input",
      message: expect.stringMatching(/^Invalid arguments for auctions_browse\. .*limit: Too big: expected number to be <=50\. page: Too big: expected number to be <=1000\.$/),
      fields: ["sort", "limit", "page"],
    });
    expect(problemOf(await mcp.call(reader, "auctions_search_items"))).toMatchObject({ reason: "invalid_input", fields: ["query"] });
    const nested = await mcp.call(reader, "crafting_recommend", { mode: "buy_all", professions: [{ profession: "Mining", skill: 900 }] });
    expect(problemOf(nested)).toMatchObject({ fields: ["professions.skill"], message: expect.stringMatching(/professions\.0\.skill: Too big/) });

    const endless = problemOf(await mcp.call(personal, "crafting_set_my_professions", { addRecipes: Array.from({ length: 200 }, () => -1) }));
    expect(endless.fields).toEqual(["addRecipes"]);
    expect(endless.message).toMatch(/And 195 more\.$/);
    expect(endless.message.length).toBeLessThan(600);
  });

  it("tells an agent that still sends asOf alone what to send, in the tool's own words", async () => {
    expect(problemOf(await mcp.call(personal, "auctions_mark_watchlist_seen", { asOf: "2026-12-01T00:00:00Z", market: "us-normal-alliance" }))).toEqual({
      reason: "invalid_input",
      message:
        "Invalid arguments for auctions_mark_watchlist_seen. seenKeys: Nothing was marked as seen: this tool needs seenKeys, a time is not enough. Call auctions_get_watchlist, tell the user what is new there, and pass the seenKey of each watch you told them about as seenKeys.",
      fields: ["seenKeys"],
    });
  });

  it("has a reason too when there is no such tool", async () => {
    expect(problemOf(await mcp.call(reader, "auctions_guess"))).toMatchObject({ reason: "not_found", message: expect.stringMatching(/"auctions_guess"/) });
  });

  it("says that the site failed, and nothing about the query, when it did", async () => {
    await mcp.pg.db.execute("ALTER TABLE auctions.markets RENAME COLUMN slug TO away");
    try {
      const result = await mcp.call(reader, "auctions_get_item_price", { itemId: 2589 });
      expect(problemOf(result)).toMatchObject({ reason: "server_error" });
      expect(JSON.stringify(result)).not.toMatch(/select|slug|params|us-normal/i);
    } finally {
      await mcp.pg.db.execute("ALTER TABLE auctions.markets RENAME COLUMN away TO slug");
    }
    expect((await mcp.call(reader, "auctions_get_item_price", { itemId: 2589 })).isError).toBeUndefined();
  });

  it("reaches a client built with the official SDK whole", async () => {
    const client = new Client({ name: "test", version: "0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(mcp.url), { requestInit: { headers: { authorization: `Bearer ${reader}` } } }));
    try {
      await client.listTools();
      const result = (await client.callTool({ name: "auctions_get_item_price", arguments: { itemId: 99_999_999 } })) as RawResult;
      expect(problemOf(result)).toMatchObject({ reason: "not_found", fields: ["itemId"] });
    } finally {
      await client.close();
    }
  });
});

it("a message alone is still a failure, with the reason `unspecified`", () => {
  expect(problemOf(fail("Something is off.") as RawResult)).toEqual({ reason: "unspecified", message: "Something is off." });
});
