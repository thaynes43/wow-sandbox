import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AuctionCategory } from "@wow/auctions";
import { parseItem, storeItems } from "@wow/auctions/feed";
import { itemRecord } from "@wow/auctions/testing";
import { writeListings, writeMadeUpDetails, writeMadeUpMarket } from "@wow/auctions/testing/market";
import { startTestMcp, type TestMcp } from "./testing/server.js";
import { BROWSE_TOOL_LIMITS } from "./tools/auction-browse.js";
import { findCategory, pageView, reversedRange } from "./tools/auction-lists.js";
import type { Problem } from "./tools/errors.js";

// Categories, ranges and pages of auctions_browse and auctions_find_deals
// (ADR-013), over the real endpoint. Everything listed is made up.

const TOOLS = ["auctions_browse", "auctions_find_deals"] as const;
type Tool = (typeof TOOLS)[number];
type Answer = {
  matches: number;
  page: number;
  pages: number;
  nextPage: number | null;
  cutOff?: { matches: number; note: string };
  items?: { id: number; category: string; subcategory: string }[];
  deals?: { item: { id: number; category: string } }[];
};

/** Six items, each a deal: one listing at 2 gold where the others ask 10. */
const SMALL = { slug: "us-roleplay-horde", region: "us", ruleset: "roleplay", rulesetId: 3, faction: "horde" } as const;
const SIX = [900_201, 900_202, 900_203, 900_204, 900_205, 900_206];

let mcp: TestMcp;
let token: string;

beforeAll(async () => {
  mcp = await startTestMcp();
  token = await mcp.token();
  // The default market: more items than there are pages of one.
  const { items } = await writeMadeUpMarket(mcp.pg.db, { count: 1_100 });
  await writeMadeUpDetails(mcp.pg.db, items);
  await writeListings(mcp.pg.db, {
    at: new Date(Date.now() - 20 * 60 * 1000),
    market: SMALL,
    listings: SIX.map((id) => [id, [20_000, 100_000, 101_000, 102_000, 103_000, 104_000]]),
  });
  await storeItems(mcp.pg.db, SIX.map((id) => parseItem(id, itemRecord({ id, name: `Made-up Plate ${id}`, class: [4, "Armor"], subclass: [4, "Plate"], requiredLevel: 30 }))));
});
afterAll(() => mcp?.stop());

async function answer(tool: Tool, args: Record<string, unknown>): Promise<Answer> {
  const result = await mcp.call(token, tool, args);
  expect(result.isError, result.content[0]!.text).toBeUndefined();
  return JSON.parse(result.content[0]!.text) as Answer;
}
async function problem(tool: Tool, args: Record<string, unknown>): Promise<Problem> {
  const result = await mcp.call(token, tool, args);
  expect(result.isError, JSON.stringify(args)).toBe(true);
  return (result.structuredContent as { error: Problem }).error;
}
const idsOf = (a: Answer) => a.items?.map((i) => i.id) ?? a.deals!.map((d) => d.item.id);

describe.each(TOOLS)("categories in %s", (tool) => {
  const armorPlate = 'category "Armor" with subcategory "Plate"';

  it("refuses a pair that does not belong together, and names the one that does", async () => {
    expect(await problem(tool, { category: "NoSuchCategory", subcategory: "Plate", limit: 1 })).toEqual({
      reason: "not_found",
      message: `No category "NoSuchCategory" is listed. Did you mean ${armorPlate}?`,
      fields: ["category"],
    });
    expect(await problem(tool, { category: "Trade Goods", subcategory: "Plate", limit: 1 })).toEqual({
      reason: "not_found",
      message: `Trade Goods has no subcategory "Plate" listed. Did you mean ${armorPlate}?`,
      fields: ["category", "subcategory"],
    });
    expect(await problem(tool, { category: "none", subcategory: "Plate", limit: 1 })).toEqual({
      reason: "invalid_input",
      message: `category "none" is for items whose category is unknown, so it has no subcategories. Use ${armorPlate}.`,
      fields: ["category", "subcategory"],
    });
  });

  it("lists the valid names for one it does not know", async () => {
    const sub = await problem(tool, { category: "Trade Goods", subcategory: "Swords of Glass" });
    expect(sub).toMatchObject({ reason: "not_found", fields: ["subcategory"], message: expect.stringMatching(/^Trade Goods has no subcategory "Swords of Glass" listed\. It has: Cloth, .*Herb/) });
    const all = /Categories: .*Armor \(.*Plate.*\).*none/;
    expect(await problem(tool, { category: "Mounts" })).toMatchObject({ reason: "not_found", fields: ["category"], message: expect.stringMatching(all) });
    expect(await problem(tool, { category: "Mounts", subcategory: "Horses" })).toMatchObject({ reason: "not_found", fields: ["category", "subcategory"], message: expect.stringMatching(all) });
    expect(await problem(tool, { subcategory: "Armor" })).toEqual({ reason: "invalid_input", message: '"Armor" is a category, not a subcategory. Give it as category.', fields: ["subcategory"] });
  });

  it("asks which one for a name two categories have", async () => {
    for (const args of [{ category: "Cloth" }, { subcategory: "Cloth" }]) {
      expect(await problem(tool, args)).toEqual({
        reason: "invalid_input",
        message: '"Cloth" is in more than one category: Armor: Cloth; Trade Goods: Cloth. Give both category and subcategory.',
        fields: Object.keys(args),
      });
    }
    await answer(tool, { category: "Armor", subcategory: "Cloth" });
    await answer(tool, { category: "trade good", subcategory: "cloth" });
  });

  it("keeps the shortcuts: a subcategory alone, in either argument, and none", async () => {
    const pair = await answer(tool, { category: "Armor", subcategory: "Plate", limit: 50 });
    expect(await answer(tool, { subcategory: "Plate", limit: 50 })).toEqual(pair);
    expect(await answer(tool, { category: "Plate", limit: 50 })).toEqual(pair);
    await answer(tool, { category: "Potions" });
    await answer(tool, { category: "none" });
  });
});

it("answers from the category asked for", async () => {
  const plate = await answer("auctions_browse", { category: "Armor", subcategory: "Plate", limit: 50 });
  expect(plate.items!.length).toBeGreaterThan(5);
  expect(plate.items!.every((i) => i.category === "Armor" && i.subcategory === "Plate")).toBe(true);
  const potions = await answer("auctions_browse", { category: "Potions", limit: 50 });
  expect(potions.items!.length).toBeGreaterThan(5);
  expect(potions.items!.every((i) => i.subcategory === "Potions")).toBe(true);
  const none = await answer("auctions_browse", { category: "none", limit: 50 });
  expect(none.items!.length).toBeGreaterThan(5);
  expect(none.items!.every((i) => i.category === null)).toBe(true);
});

describe("ranges", () => {
  it.each(TOOLS)("refuses reversed levels in %s", async (tool) => {
    expect(await problem(tool, { minLevel: 50, maxLevel: 25 })).toEqual({
      reason: "invalid_input",
      message: "minLevel 50 is above maxLevel 25, so nothing could match. Swap them, or leave one out.",
      fields: ["minLevel", "maxLevel"],
    });
    const { matches } = await answer(tool, { market: SMALL.slug, minLevel: 30, maxLevel: 30 });
    expect(matches).toBe(6);
    for (const args of [{ minLevel: 0, maxLevel: 0 }, { maxLevel: 0 }, { minLevel: 31 }]) expect((await answer(tool, { market: SMALL.slug, ...args })).matches).toBe(0);
    expect((await answer(tool, { market: SMALL.slug, minLevel: 0 })).matches).toBe(6);
  });

  it("refuses reversed prices in auctions_browse", async () => {
    expect(await problem("auctions_browse", { minPrice: 50, maxPrice: 25 })).toEqual({
      reason: "invalid_input",
      message: "minPrice 50 is above maxPrice 25, so nothing could match. Swap them, or leave one out.",
      fields: ["minPrice", "maxPrice"],
    });
    const both = await problem("auctions_browse", { minPrice: 50, maxPrice: 25, minLevel: 2, maxLevel: 1 });
    expect(both.fields).toEqual(["minLevel", "maxLevel", "minPrice", "maxPrice"]);
    const matches = async (args: Record<string, unknown>) => (await answer("auctions_browse", { market: SMALL.slug, ...args })).matches;
    expect(await matches({ minPrice: 20_000, maxPrice: 20_000 })).toBe(6);
    expect(await matches({ minPrice: 0, maxPrice: 0 })).toBe(0);
    expect(await matches({ minPrice: 20_001 })).toBe(0);
    expect(await matches({ maxPrice: 20_000 })).toBe(6);
  });

  it("only compares what is given", () => {
    expect(reversedRange(["a", undefined, "b", 1], ["c", 1, "d", undefined], ["e", 0, "f", 0])).toBeNull();
  });
});

describe.each(TOOLS)("pages of %s", (tool) => {
  const market = SMALL.slug;

  /** Every id, read as the tool says: from nextPage to nextPage until it is null. */
  async function walk(args: Record<string, unknown>) {
    const ids: number[] = [];
    let calls = 0;
    for (let page: number | null = 1; page !== null; calls++) {
      const got: Answer = await answer(tool, { ...args, page });
      expect(got.page).toBe(page);
      ids.push(...idsOf(got));
      page = got.nextPage;
    }
    return { ids, calls };
  }

  it("end where nextPage is null, with every match once", async () => {
    // One page, several, and several that are exactly full.
    for (const [limit, calls] of [[6, 1], [50, 1], [4, 2], [3, 2], [2, 3], [1, 6]] as const) {
      const read = await walk({ market, limit });
      expect(read.calls, `limit ${limit}`).toBe(calls);
      expect([...read.ids].sort(), `limit ${limit}`).toEqual(SIX);
    }
  });

  it("have one empty page for a search without matches, which succeeds", async () => {
    const none = await answer(tool, { market, query: "no such name" });
    expect(none).toMatchObject({ matches: 0, page: 1, pages: 1, nextPage: null });
    expect(none).not.toHaveProperty("cutOff");
    expect(idsOf(none)).toEqual([]);
  });

  it("are refused past the last one, instead of repeating it", async () => {
    const past = await problem(tool, { market, limit: 3, page: 3 });
    expect(past).toEqual({ reason: "past_last_page", message: expect.stringMatching(/^There is no page 3 in the data of 20.*Z: the matches \(6\) end on page 2\.$/), fields: ["page"] });
    expect(await problem(tool, { market, query: "no such name", page: 2 })).toMatchObject({ reason: "past_last_page", message: expect.stringMatching(/nothing matches/) });
    expect(await problem(tool, { market, page: 1001 })).toMatchObject({ reason: "invalid_input", fields: ["page"] });
  });
});

describe("more matches than pages can reach", () => {
  it("says how many are left out and which limit reaches them, from the first page on", async () => {
    const first = await answer("auctions_browse", { sort: "name", limit: 1 });
    expect(first.matches).toBeGreaterThan(BROWSE_TOOL_LIMITS.pageMax);
    expect(first).toMatchObject({ page: 1, pages: 1000, nextPage: 2, cutOff: { matches: first.matches - 1000, note: expect.stringMatching(/Page 1000 is the last.*a limit of at least 2, or narrower filters/) } });

    const last = await answer("auctions_browse", { sort: "name", limit: 1, page: 1000 });
    expect(last).toMatchObject({ matches: first.matches, page: 1000, pages: 1000, nextPage: null, cutOff: first.cutOff });

    const enough = await answer("auctions_browse", { sort: "name", limit: 2 });
    expect(enough).not.toHaveProperty("cutOff");
    expect(enough.pages).toBe(Math.ceil(first.matches / 2));
  });

  it("reads a large market whole, each item once", async () => {
    const seen = new Set<number>();
    let read = 0;
    let matches = 0;
    for (let page: number | null = 1; page !== null; ) {
      const got: Answer = await answer("auctions_browse", { sort: "name", limit: 50, page });
      for (const id of idsOf(got)) seen.add(id);
      read += got.items!.length;
      matches = got.matches;
      page = got.nextPage;
    }
    expect([seen.size, read]).toEqual([matches, matches]);
  });

  it("suggests a limit of 8 for the 7,447 matches of GitHub issue 17, and no limit where none is enough", () => {
    const max = { page: 1000, limit: 50 };
    const view = (total: number, limit: number) => pageView({ asked: 1, total, pages: Math.ceil(total / limit), limit, dataAt: new Date() }, max);
    expect(view(7447, 1)).toMatchObject({ matches: 7447, pages: 1000, cutOff: { matches: 6447, note: expect.stringMatching(/a limit of at least 8, or narrower filters\.$/) } });
    expect(view(7447, 8)).toEqual({ matches: 7447, page: 1, pages: 931, nextPage: 2 });
    expect(view(8000, 8)).toEqual({ matches: 8000, page: 1, pages: 1000, nextPage: 2 });
    expect(view(60_000, 50)).toMatchObject({ cutOff: { matches: 10_000, note: expect.stringMatching(/10000 matches\. Use narrower filters\.$/) } });
  });
});

it("has no category to offer while none is known", () => {
  const known: AuctionCategory[] = [];
  expect(findCategory(known, "Armor")).toMatchObject({ error: { reason: "no_data", fields: ["category"] } });
  expect(findCategory(known, "none", "Plate")).toMatchObject({ error: { reason: "no_data", fields: ["category", "subcategory"] } });
  expect(findCategory(known, "none")).toBe("none");
  expect(findCategory(known)).toBeNull();
});
