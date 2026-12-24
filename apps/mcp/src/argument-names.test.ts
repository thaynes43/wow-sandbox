import { afterAll, beforeAll, expect, it } from "vitest";
import { seedSampleData } from "@wow/auctions";
import { startTestMcp, type TestMcp } from "./testing/server.js";
import type { Problem } from "./tools/errors.js";

// A name a tool does not know is refused (ADR-013), over the real endpoint.

let mcp: TestMcp;
let token: string;
let published: string;
let names: string[];

beforeAll(async () => {
  mcp = await startTestMcp();
  await seedSampleData(mcp.pg.db);
  token = await mcp.token("read personal upload");
  const { result } = await mcp.rpc(token, "tools/list");
  published = JSON.stringify(result);
  names = (result as { tools: { name: string }[] }).tools.map((t) => t.name);
});
afterAll(() => mcp?.stop());

async function refused(name: string, args: Record<string, unknown>): Promise<Problem> {
  const result = await mcp.call(token, name, args);
  expect(result.isError, `${name} ${JSON.stringify(args)}`).toBe(true);
  return (result.structuredContent as { error: Problem }).error;
}

const id = "00000000-0000-4000-8000-000000000000";
/** Arguments each tool takes. A new tool gets a line here. */
const VALID: Record<string, Record<string, unknown>> = {
  auctions_browse: {},
  auctions_create_upload_link: { market: "us-normal-alliance" },
  auctions_find_deals: {},
  auctions_get_item_history: { itemId: 2589 },
  auctions_get_item_price: { itemId: 2589 },
  auctions_get_item_records: { itemId: 2589 },
  auctions_get_upload: {},
  auctions_get_watchlist: {},
  auctions_list_markets: {},
  auctions_mark_watchlist_seen: { seenKeys: ["old"] },
  auctions_price_quantity: { items: [{ item: 2589, quantity: 5, suffixId: 0 }] },
  auctions_search_items: { query: "cloth" },
  auctions_unwatch_item: { watchId: id },
  auctions_watch_item: { itemId: 2589 },
  crafting_get_my_professions: {},
  crafting_list_professions: {},
  crafting_margins: { profession: "Tailoring" },
  crafting_price_recipe: { recipeId: 18402 },
  crafting_recommend: { mode: "buy_all", professions: [{ profession: "Tailoring", skill: 245 }] },
  crafting_search_recipes: {},
  crafting_set_my_professions: { professions: [{ profession: "Mining", skill: 5 }] },
  favor_list_crates: {},
  favor_list_rewards: {},
  gear_create_upload_link: {},
  gear_get_spec_gear: {},
  gear_get_upload: {},
  gear_list_characters: {},
  gear_list_items: {},
  gear_save_choices: { mainSpec: "primary" },
  favor_plan: { rewards: [{ itemId: 251366, quantity: 1 }], owned: [{ itemId: 2841, quantity: 30 }] },
};

it("every tool refuses a name it does not have, and does nothing", async () => {
  expect(Object.keys(VALID).sort()).toEqual([...names].sort());
  for (const [name, args] of Object.entries(VALID)) {
    const error = await refused(name, { ...args, colour: "red" });
    expect(error, name).toMatchObject({ reason: "invalid_input", fields: ["colour"], message: expect.stringMatching(new RegExp(`^Invalid arguments for ${name}\\. colour: no such argument, (only .*market.*|only .*\\w|there are none)\\.$`)) });
  }
  expect((await mcp.pg.db.execute("SELECT 1 FROM crafting.professions UNION ALL SELECT 1 FROM auctions.uploads UNION ALL SELECT 1 FROM auctions.watches UNION ALL SELECT 1 FROM gear.uploads")).rows).toHaveLength(0);
});

it("every tool still takes the names it has", async () => {
  for (const [name, args] of Object.entries(VALID)) {
    const result = await mcp.call(token, name, args);
    expect(result.content[0]!.text, name).not.toMatch(/no such argument/);
  }
});

it("names the argument that was obviously meant", async () => {
  expect(await refused("auctions_browse", { minprice: 5 })).toEqual({
    reason: "invalid_input",
    message: "Invalid arguments for auctions_browse. minprice: no such argument, did you mean minPrice?",
    fields: ["minprice"],
  });
  const meant = async (name: string, args: Record<string, unknown>) => /did you mean (\w+)\?/.exec((await refused(name, args)).message)?.[1];
  expect(await meant("auctions_browse", { max_price: 5 })).toBe("maxPrice");
  expect(await meant("auctions_browse", { catagory: "Armor" })).toBe("category");
  expect(await meant("auctions_browse", { categoryy: "Armor" })).toBe("category");
  expect(await meant("auctions_browse", { subcatgory: "Plate" })).toBe("subcategory");
  expect(await meant("favor_plan", { favour: 30 })).toBe("favor");
  expect(await meant("auctions_price_quantity", { items: [{ item: 2589, quantity: 1 }], price: 1 })).toBe("prices");
});

it("guesses nothing that could mean the opposite, and lists the names instead", async () => {
  // This tool has a highest price only.
  const { message } = await refused("auctions_find_deals", { minPrice: 5 });
  expect(message).toMatch(/minPrice: no such argument, only market, query, .*maxPrice, .*page\.$/);
  expect(message).not.toMatch(/did you mean/);
});

it("looks inside lists too", async () => {
  expect(await refused("auctions_price_quantity", { items: [{ item: 2589, quantity: 5 }, { item: 2589, quantity: 1, suffix_id: 7 }] })).toEqual({
    reason: "invalid_input",
    message: "Invalid arguments for auctions_price_quantity. items.1.suffix_id: no such argument, did you mean suffixId?",
    fields: ["items.suffix_id"],
  });
  const mining = { profession: "Mining", skill: 5 };
  for (const [name, args] of [
    ["crafting_recommend", { mode: "buy_all", professions: [{ ...mining, level: 60 }] }],
    ["crafting_set_my_professions", { professions: [{ ...mining, level: 60 }] }],
  ] as const) {
    expect(await refused(name, args), name).toMatchObject({ fields: ["professions.level"], message: expect.stringMatching(/professions\.0\.level: no such argument, only profession, skill\.$/) });
  }
  expect(await refused("favor_plan", { rewards: [{ itemId: 251366, quantty: 2 }] })).toMatchObject({ fields: ["rewards.quantty"], message: expect.stringMatching(/did you mean quantity\?$/) });
  expect(await refused("favor_plan", { favor: 10, owned: [{ itemId: 2841, quantity: 1, id: 1 }] })).toMatchObject({ fields: ["owned.id"] });
});

it("says first what the schema has against the arguments", async () => {
  expect(await refused("auctions_search_items", { quer: "cloth" })).toMatchObject({ fields: ["query"] });
  expect(await refused("auctions_browse", { limit: 500, minprice: 5 })).toMatchObject({ fields: ["limit"] });
});

it("stays short whatever is sent", async () => {
  const many = await refused("auctions_browse", Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`x${i}`, i])));
  expect(many.message).toMatch(/And 295 more\.$/);
  expect(many.message.length).toBeLessThan(2000);
  expect(many.fields!.length).toBeLessThanOrEqual(20);
  expect((await refused("auctions_browse", { ["y".repeat(5000)]: 1 })).message.length).toBeLessThan(1000);
});

it("lets Codex's own link_id through at the top, and nowhere else", async () => {
  expect((await mcp.call(token, "auctions_list_markets", { link_id: "link_1" })).isError).toBeUndefined();
  expect(await refused("auctions_price_quantity", { items: [{ item: 2589, quantity: 1, link_id: "link_1" }] })).toMatchObject({ fields: ["items.link_id"] });
});

// Clients that read `additionalProperties: false` may drop the name themselves
// instead of sending it, and then nobody tells the agent.
it("does not declare the refusal in the published schemas", () => {
  expect(published).not.toContain("additionalProperties");
});
