import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, users } from "@wow/db";
import { startTestPostgres, type TestPostgres } from "@wow/db/testing";
import { claimUploadLink, markets, runUpload, seedSampleData } from "@wow/auctions";
import { parseItem, storeItems } from "@wow/auctions/feed";
import { asBytes, fakeExport, itemRecord } from "@wow/auctions/testing";
import { revokeUserAccess } from "@wow/auth";
import {
  createAuthorizationTransaction,
  exchangeAuthorizationCode,
  grantConsent,
  registerClient,
  resolveAuthorizationClient,
  validateAuthorizationParams,
} from "@wow/oauth";
import { createHash, randomBytes } from "node:crypto";
import { buildApp } from "./app.js";
import { writeListings, writeMadeUpDetails, writeMadeUpMarket, type MadeUpItem } from "@wow/auctions/testing/market";
import { BROWSE_TOOL_LIMITS } from "./tools/auction-browse.js";
import { AUCTION_TOOL_LIMITS } from "./tools/auctions.js";
import { CRAFTING_TOOL_LIMITS } from "./tools/crafting.js";
import { DEAL_TOOL_LIMITS } from "./tools/deals.js";
import { FAVOR_TOOL_LIMITS } from "./tools/favor.js";
import { UPLOAD_TOOL_LIMITS } from "./tools/uploads.js";

// The MCP server over HTTP against a seeded Postgres, with tokens minted by the
// real authorization server functions.

const ORIGIN = "https://wowforever.example.test";
let pg: TestPostgres;
let server: Server;
let base: string;
let userId: string;

async function mintToken(scope = "read offline_access"): Promise<string> {
  const reg = await registerClient(pg.db, { redirect_uris: ["http://127.0.0.1/callback"], client_name: "Test Agent" });
  const client = (await resolveAuthorizationClient(pg.db, reg.client_id, "http://127.0.0.1/callback"))!;
  const verifier = randomBytes(32).toString("base64url");
  const validated = validateAuthorizationParams({
    responseType: "code",
    scope,
    codeChallenge: createHash("sha256").update(verifier).digest("base64url"),
    codeChallengeMethod: "S256",
  });
  const { txnId } = await createAuthorizationTransaction(pg.db, {
    client,
    userId,
    redirectUri: "http://127.0.0.1/callback",
    validated,
  });
  const { redirectUrl } = await grantConsent(pg.db, txnId, userId);
  const code = new URL(redirectUrl).searchParams.get("code")!;
  const tokens = await exchangeAuthorizationCode(pg.db, { client, code, codeVerifier: verifier, checkAccess: async () => "ok" });
  return tokens.access_token;
}

let nextId = 1;
async function rpc(token: string | null, method: string, params: Record<string, unknown> = {}) {
  const res = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
  });
  const body = res.headers.get("content-type")?.includes("json") ? ((await res.json()) as Record<string, unknown>) : null;
  return { res, body };
}

async function callTool(token: string, name: string, args: Record<string, unknown> = {}) {
  const { res, body } = await rpc(token, "tools/call", { name, arguments: args });
  expect(res.status).toBe(200);
  const result = body!.result as { isError?: boolean; content: { type: string; text: string }[] } | undefined;
  if (!result) return { error: body!.error as { message: string } };
  const text = result.content[0]!.text;
  return { isError: result.isError === true, text, data: result.isError ? null : (JSON.parse(text) as Record<string, unknown>) };
}

beforeAll(async () => {
  process.env.SITE_URL = ORIGIN;
  pg = await startTestPostgres();
  await seedSampleData(pg.db);
  userId = (await pg.db.insert(users).values({ email: "mcp-user@example.test" }).returning({ id: users.id }))[0]!.id;
  await new Promise<void>((resolve) => {
    server = buildApp(pg.db).listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  await pg?.stop();
});

describe("authentication", () => {
  it("rejects a call with no token and points at the resource metadata", async () => {
    const { res } = await rpc(null, "tools/list");
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe(
      `Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`,
    );
    const call = await rpc(null, "tools/call", { name: "auctions_list_markets", arguments: {} });
    expect(call.res.status).toBe(401);
  });

  it("rejects an unknown token", async () => {
    const { res } = await rpc("not-a-real-token", "tools/call", { name: "auctions_list_markets", arguments: {} });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain('error="invalid_token"');
  });

  it("rejects a token without the read scope", async () => {
    const token = await mintToken("offline_access");
    const { res } = await rpc(token, "tools/list");
    expect(res.status).toBe(403);
  });

  it("rejects the token of a user whose access was revoked (removed from the group)", async () => {
    const other = (await pg.db.insert(users).values({ email: "removed@example.test" }).returning({ id: users.id }))[0]!.id;
    const saved = userId;
    userId = other;
    const token = await mintToken();
    userId = saved;
    expect((await rpc(token, "tools/list")).res.status).toBe(200);
    await revokeUserAccess(pg.db, other, "not_in_group");
    const after = await rpc(token, "tools/call", { name: "auctions_list_markets", arguments: {} });
    expect(after.res.status).toBe(401);
  });

  it("answers GET and DELETE with 401 without a token and 405 with one", async () => {
    expect((await fetch(`${base}/mcp`)).status).toBe(401);
    const token = await mintToken();
    const get = await fetch(`${base}/mcp`, { headers: { authorization: `Bearer ${token}` } });
    expect(get.status).toBe(405);
    const del = await fetch(`${base}/mcp`, { method: "DELETE", headers: { authorization: `Bearer ${token}` } });
    expect(del.status).toBe(405);
  });
});

describe("tools", () => {
  let token: string;
  beforeAll(async () => {
    token = await mintToken();
  });

  it("initializes and lists its tools, each named after its section, and says which ones write", async () => {
    const init = await rpc(token, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "0" },
    });
    expect(init.res.status).toBe(200);
    const result = init.body!.result as { instructions: string; serverInfo: { name: string } };
    expect(result.serverInfo.name).toBe("wowforever");
    expect(result.instructions).toMatch(/not sale prices/);

    const { body } = await rpc(token, "tools/list");
    const tools = (body!.result as { tools: { name: string; annotations?: { readOnlyHint?: boolean } }[] }).tools;
    expect(tools.map((t) => t.name).sort()).toEqual([
      "auctions_browse",
      "auctions_create_upload_link",
      "auctions_find_deals",
      "auctions_get_item_history",
      "auctions_get_item_price",
      "auctions_get_item_records",
      "auctions_get_upload",
      "auctions_get_watchlist",
      "auctions_list_markets",
      "auctions_mark_watchlist_seen",
      "auctions_price_quantity",
      "auctions_search_items",
      "auctions_unwatch_item",
      "auctions_watch_item",
      "crafting_get_my_professions",
      "crafting_list_professions",
      "crafting_margins",
      "crafting_price_recipe",
      "crafting_recommend",
      "crafting_search_recipes",
      "crafting_set_my_professions",
      "favor_list_crates",
      "favor_list_rewards",
      "favor_plan",
      "gear_create_upload_link",
      "gear_get_spec_gear",
      "gear_get_upload",
      "gear_list_characters",
      "gear_list_items",
      "gear_save_choices",
    ]);
    expect(tools.filter((t) => t.annotations?.readOnlyHint !== true).map((t) => t.name).sort()).toEqual([
      "auctions_create_upload_link",
      "auctions_mark_watchlist_seen",
      "auctions_unwatch_item",
      "auctions_watch_item",
      "crafting_set_my_professions",
      "gear_create_upload_link",
      "gear_save_choices",
    ]);
  });

  it("lists the seed markets", async () => {
    const { data } = await callTool(token, "auctions_list_markets");
    const markets = data!.markets as { slug: string; label: string; sampleData: boolean }[];
    expect(markets.map((m) => m.slug)).toEqual(["us-normal-alliance", "us-normal-horde"]);
    expect(markets.every((m) => m.sampleData)).toBe(true);
  });

  it("searches items in the default market, within the cap", async () => {
    const { data } = await callTool(token, "auctions_search_items", { query: "cloth" });
    expect(data!.market).toBe("us-normal-alliance");
    const items = data!.items as { name: string; scan: { lowestUnitBuyout: { copper: number; text: string } | null } | null }[];
    expect(items.map((i) => i.name)).toContain("Linen Cloth");
    const linen = items.find((i) => i.name === "Linen Cloth")!;
    expect(Number.isInteger(linen.scan!.lowestUnitBuyout!.copper)).toBe(true);
    expect(linen.scan!.lowestUnitBuyout!.text).toMatch(/c$/);

    const many = await callTool(token, "auctions_search_items", { query: "e", limit: AUCTION_TOOL_LIMITS.searchMax });
    expect((many.data!.items as unknown[]).length).toBeLessThanOrEqual(AUCTION_TOOL_LIMITS.searchMax);
    const tooMany = await callTool(token, "auctions_search_items", { query: "e", limit: 500 });
    expect(tooMany.isError || tooMany.error).toBeTruthy();
  });

  it("returns an item's latest price per variant", async () => {
    const { data } = await callTool(token, "auctions_get_item_price", { itemId: 990001, market: "us-normal-horde" });
    expect((data!.item as { name: string }).name).toBe("Trailworn Cloak");
    expect(data!.market).toBe("us-normal-horde");
    const scan = data!.scan as { variants: { suffixName: string; sampleData: boolean; scanAgeHours: number }[]; unseenVariants: unknown[] };
    expect(scan.variants.length + scan.unseenVariants.length).toBe(3);
    expect(scan.variants.every((v) => v.sampleData && v.scanAgeHours >= 0)).toBe(true);
    expect(data!.blizzard).toBeNull();
  });

  it("returns bounded scan history", async () => {
    const { data } = await callTool(token, "auctions_get_item_history", { itemId: 2589, source: "scans", days: 45, limit: 7 });
    expect(data!.source).toBe("scans");
    expect((data!.points as unknown[]).length).toBe(7);
    expect(data!.truncated).toBe(true);
    const tooLong = await callTool(token, "auctions_get_item_history", { itemId: 2589, limit: 10_000 });
    expect(tooLong.isError || tooLong.error).toBeTruthy();
  });

  describe("with Blizzard data", () => {
    // Made-up Blizzard rows for the default market: Linen Cloth (a seed item)
    // and an item only Blizzard lists, with a bonus-id variant.
    const dataAt = new Date(Date.now() - 30 * 60 * 1000);
    beforeAll(async () => {
      const { pool: client } = createDatabase(pg.url);
      const market = await client.query("SELECT id FROM auctions.markets WHERE slug = 'us-normal-alliance'");
      const marketId = Number(market.rows[0].id);
      const snap = await client.query(
        `INSERT INTO auctions.api_snapshots (market_id, fetched_at, expires_at, house_id, auctions_modified_at, commodities_modified_at)
         VALUES ($1, now(), now() + interval '29 days', 4001, $2, $2) RETURNING id`,
        [marketId, dataAt],
      );
      await client.query(
        `INSERT INTO auctions.api_item_prices
           (snapshot_id, market_id, fetched_at, expires_at, item_id, suffix_id, auctions, quantity, min_unit_buyout, median_unit_buyout)
         SELECT s.id, s.market_id, s.fetched_at, s.expires_at, v.item_id, v.suffix_id, v.auctions, v.quantity, v.min, v.median
           FROM auctions.api_snapshots s,
                (VALUES (2589, 0, 30, 600, 12, 15), (900801, 0, 2, 2, 7000, 7500), (900801, 7001, 1, 1, 9000, 9000))
                  AS v (item_id, suffix_id, auctions, quantity, min, median)
          WHERE s.id = $1`,
        [snap.rows[0].id],
      );
      await client.end();
    });

    it("lists the market's Blizzard data time", async () => {
      const { data } = await callTool(token, "auctions_list_markets");
      const [alliance] = data!.markets as { blizzard: { source: string; dataAt: string } | null }[];
      expect(alliance!.blizzard).toMatchObject({ source: "Blizzard", dataAt: dataAt.toISOString() });
    });

    it("names Blizzard as the source of each Blizzard price", async () => {
      const { data } = await callTool(token, "auctions_search_items", { query: "linen" });
      const [linen] = data!.items as { blizzard: { source: string; lowestUnitBuyout: { copper: number } }; scan: { sampleData: boolean } }[];
      expect(linen!.blizzard).toMatchObject({ source: "Blizzard", lowestUnitBuyout: { copper: 12 } });
      expect(linen!.scan.sampleData).toBe(true);

      const price = await callTool(token, "auctions_get_item_price", { itemId: 900801 });
      expect(price.data!.item).toMatchObject({ name: "Item 900801", nameKnown: false });
      const blizzard = price.data!.blizzard as { source: string; variants: { suffixId: number; variant: string }[] };
      expect(blizzard.source).toBe("Blizzard");
      expect(blizzard.variants.map((v) => v.variant)).toEqual(["No bonus", "Bonus 7001"]);
      expect((price.data!.scan as { variants: unknown[] }).variants).toEqual([]);
    });

    it("returns Blizzard history by default, at most 30 days", async () => {
      const { data } = await callTool(token, "auctions_get_item_history", { itemId: 900801, suffixId: 7001, days: 90 });
      expect(data).toMatchObject({ source: "Blizzard", days: 30, variant: { suffixId: 7001, variant: "Bonus 7001" } });
      expect(data!.points).toEqual([
        { dataAt: dataAt.toISOString(), minUnitBuyout: 9000, medianUnitBuyout: 9000, quantity: 1, auctions: 1 },
      ]);
    });
  });

  it("says so when a market has no Blizzard data to browse", async () => {
    const { isError, text } = await callTool(token, "auctions_browse", { market: "us-normal-horde" });
    expect(isError).toBe(true);
    expect(text).toMatch(/no Blizzard data yet/);
  });

  describe("browsing a whole auction house", () => {
    // A made-up house of a few hundred items in two snapshots, a day apart. It
    // replaces the few rows above, so this block comes after them.
    let items: MadeUpItem[];
    type Item = {
      id: number;
      category: string | null;
      auctions: number;
      lowestUnitBuyout: { copper: number } | null;
      change: { percent: number; from: { copper: number }; to: { copper: number } } | null;
    };
    beforeAll(async () => {
      await pg.db.execute("DELETE FROM auctions.api_snapshots");
      ({ items } = await writeMadeUpMarket(pg.db, { count: 600 }));
    });
    // The favor tests below plan with the seed's prices and their own item details.
    afterAll(async () => {
      await pg.db.execute("DELETE FROM auctions.api_snapshots");
      await pg.db.execute("DELETE FROM auctions.api_item_names");
    });

    it("answers without categories, and says when none are known", async () => {
      const { data } = await callTool(token, "auctions_browse", { limit: BROWSE_TOOL_LIMITS.itemsMax });
      expect(data).toMatchObject({ market: "us-normal-alliance", source: "Blizzard", sort: "dropped_most", page: 1, comparison: { hoursEarlier: 24 } });
      expect((data!.items as Item[]).length).toBe(BROWSE_TOOL_LIMITS.itemsMax);
      expect(data!.pages).toBe(Math.ceil((data!.matches as number) / BROWSE_TOOL_LIMITS.itemsMax));
      const tooMany = await callTool(token, "auctions_browse", { limit: 500 });
      expect(tooMany.isError || tooMany.error).toBeTruthy();
      expect((await callTool(token, "auctions_browse", { category: "Consumable" })).text).toMatch(/No item categories are known yet/);
    });

    it("answers: what consumables under 5 gold dropped most since yesterday", async () => {
      await writeMadeUpDetails(pg.db, items);
      const { data } = await callTool(token, "auctions_browse", { category: "consumables", maxPrice: 50_000, sort: "dropped_most" });
      const found = data!.items as Item[];
      expect(found.length).toBeGreaterThan(5);
      expect(found.every((i) => i.category === "Consumable" && i.lowestUnitBuyout!.copper <= 50_000)).toBe(true);
      const changes = found.flatMap((i) => (i.change ? [i.change.percent] : []));
      expect(changes[0]).toBeLessThan(0);
      expect([...changes].sort((a, b) => a - b)).toEqual(changes);
      const top = found[0]!.change!;
      expect(top.percent).toBeCloseTo((top.to.copper / top.from.copper - 1) * 100, 0);
      expect(data!.leftOut).toMatch(/unknown/);
    });

    it("takes a subcategory by name and lists the valid names for a wrong one", async () => {
      const herbs = await callTool(token, "auctions_browse", { category: "Trade Goods", subcategory: "herb" });
      expect((herbs.data!.items as { subcategory: string }[]).every((i) => i.subcategory === "Herb")).toBe(true);
      const potions = await callTool(token, "auctions_browse", { category: "Potions" });
      expect((potions.data!.items as { subcategory: string }[]).every((i) => i.subcategory === "Potions")).toBe(true);
      const wrong = await callTool(token, "auctions_browse", { category: "Mounts" });
      expect(wrong.isError).toBe(true);
      expect(wrong.text).toMatch(/Consumable \(.*Potions.*\).*none/);
      const unknown = await callTool(token, "auctions_browse", { category: "none", sort: "name", limit: 5 });
      expect((unknown.data!.items as Item[]).every((i) => i.category === null)).toBe(true);
    });

    it("refuses a change order when there is nothing to compare with", async () => {
      await pg.db.execute("UPDATE auctions.api_snapshots SET compared_snapshot_id = NULL");
      expect((await callTool(token, "auctions_browse", { sort: "rose_most" })).text).toMatch(/no Blizzard data from about a day earlier/);
      expect((await callTool(token, "auctions_browse", { minChangePercent: 10, sort: "name" })).isError).toBe(true);
      const { data } = await callTool(token, "auctions_browse");
      expect(data).toMatchObject({ sort: "most_listed", comparison: null });
      expect((data!.items as Item[]).every((i) => i.change === null)).toBe(true);
    });
  });

  it("explains unknown markets and items", async () => {
    const market = await callTool(token, "auctions_search_items", { query: "cloth", market: "eu-pvp-horde" });
    expect(market.isError).toBe(true);
    expect(market.text).toMatch(/auctions_list_markets/);
    const item = await callTool(token, "auctions_get_item_price", { itemId: 424242 });
    expect(item.isError).toBe(true);
  });
});

describe("favor tools", () => {
  let token: string;
  beforeAll(async () => {
    token = await mintToken();
  });

  it("lists rewards by profession with their sources, within the cap", async () => {
    const { data } = await callTool(token, "favor_list_rewards", { profession: "Cooking", faction: "horde" });
    const rewards = data!.rewards as { name: string; favor: number; vendor: string; status: string; sources: string[] }[];
    expect(rewards).toHaveLength(6);
    expect(rewards.every((r) => r.vendor === "Aza'bek" && r.favor > 0 && r.sources.length > 0)).toBe(true);
    const sources = data!.sources as Record<string, { url: string }>;
    expect(rewards.flatMap((r) => r.sources).every((id) => sources[id]!.url.startsWith("https://"))).toBe(true);

    const all = await callTool(token, "favor_list_rewards", { limit: FAVOR_TOOL_LIMITS.rewardsMax });
    expect((all.data!.rewards as unknown[]).length).toBe(FAVOR_TOOL_LIMITS.rewardsMax);
    expect(all.data).toMatchObject({ truncated: true, matches: 327 });
    const tooMany = await callTool(token, "favor_list_rewards", { limit: 1000 });
    expect(tooMany.isError || tooMany.error).toBeTruthy();
  });

  describe("with item details", () => {
    // Made-up details for two real reward ids; a third has no record at Blizzard.
    const elixir = { id: 900901, name: "Made-up Elixir", effects: ["Use: Drink to gain 9 Agility. (3 Sec Cooldown)"], requiredLevel: 20 };
    beforeAll(async () => {
      const recipe = itemRecord({ id: 250364, name: "Recipe: Made-up Elixir", skill: ["Alchemy", 275], makes: elixir, materials: [[900902, "Made-up Herb", 3]] });
      await storeItems(pg.db, [parseItem(250364, recipe), parseItem(250996, null)]);
    });

    it("says what a reward does, makes and takes, and finds it by that", async () => {
      const { data } = await callTool(token, "favor_list_rewards", { query: "drink agility" });
      expect(data).toMatchObject({ matches: 1 });
      expect((data!.rewards as unknown[])[0]).toMatchObject({
        itemId: 250364,
        does: "Drink to gain 9 Agility.",
        makes: { itemId: 900901, name: "Made-up Elixir", needs: ["Requires Level 20"], materials: [{ itemId: 900902, name: "Made-up Herb", quantity: 3 }] },
        blizzardRecord: "found",
      });
      const smog = await callTool(token, "favor_list_rewards", { query: "disorienting smog" });
      expect((smog.data!.rewards as unknown[])[0]).toMatchObject({ itemId: 250996, does: null, makes: null, blizzardRecord: "no_record" });
      const other = await callTool(token, "favor_list_rewards", { query: "certification", limit: 1 });
      expect((other.data!.rewards as unknown[])[0]).toMatchObject({ does: null, makes: null, blizzardRecord: "not_yet" });
    });

    it("gives one item's whole tooltip with its price", async () => {
      const { data } = await callTool(token, "auctions_get_item_price", { itemId: 250364 });
      expect(data!.details).toMatchObject({
        source: "Blizzard",
        status: "found",
        details: { needs: ["Requires Alchemy (275)"], recipe: { item: { effects: ["Use: Drink to gain 9 Agility. (3 Sec Cooldown)"] } } },
      });
      expect((await callTool(token, "auctions_get_item_price", { itemId: 2589 })).data!.details).toEqual({
        status: "not_yet",
        known: { id: 2589, name: "Linen Cloth", quality: 1, source: "uploaded scans", note: expect.stringMatching(/not been asked/) },
      });
    });
  });

  it("lists the crates a level can open and where to hand them in", async () => {
    expect((await callTool(token, "favor_list_crates")).data!.crates).toHaveLength(30);
    const { data } = await callTool(token, "favor_list_crates", { level: 19 });
    const crates = data!.crates as { minLevel: number; fillWithOneOf: { name: string; quantity: number }[] }[];
    expect(crates).toHaveLength(14);
    expect(crates.every((c) => c.minLevel <= 19 && c.fillWithOneOf.length >= 2)).toBe(true);
    expect((data!.handIn as { alliance: { npc: string } }).alliance.npc).toBe("Marcy Baker");
  });

  it("plans with the market's prices and says when they are made up", async () => {
    const { data } = await callTool(token, "favor_plan", { rewards: [{ itemId: 251366 }] });
    expect(data).toMatchObject({
      market: "us-normal-alliance",
      status: "ready",
      favorNeeded: 30,
      priceSources: ["seed"],
      sampleData: true,
      handInTo: { npc: "Marcy Baker" },
    });
    const plan = data!.plan as { cost: { copper: number }; buy: { cost: { copper: number }; quantity: number }[]; oldestPriceAgeHours: number };
    expect(plan.buy.length).toBeGreaterThanOrEqual(2);
    expect(plan.buy.reduce((sum, b) => sum + b.cost.copper, 0)).toBe(plan.cost.copper);
    expect(plan.cost.copper).toBeGreaterThan(0);
    expect(plan.oldestPriceAgeHours).toBeGreaterThan(0);
  });

  it("says so when a market has no prices", async () => {
    await pg.db.insert(markets).values({ region: "us", ruleset: "hardcore", faction: "alliance" });
    const { data } = await callTool(token, "favor_plan", { favor: 30, market: "us-hardcore-alliance" });
    expect(data).toMatchObject({ status: "no_prices", plan: null, priceSources: [], favorReachable: 0 });
  });

  it("plans with what the player owns", async () => {
    const { data } = await callTool(token, "favor_plan", {
      rewards: [{ itemId: 251366 }],
      owned: [
        { itemId: 248703, quantity: 3 },
        { itemId: 2841, quantity: 30 },
      ],
    });
    expect(data!.status).toBe("ready");
    expect(data!.plan).toMatchObject({
      cost: { copper: 0 },
      buy: [],
      fill: [{ name: "Waylaid Crate: Apprentice Ingots", crates: 3, with: [{ name: "Bronze Bar", quantity: 30 }] }],
      favorFromCrates: 30,
      favorLeftAfterwards: 0,
    });
  });

  it("accepts a large amount when most of it is held, and says when too much is left", async () => {
    expect((await callTool(token, "favor_plan", { favor: 25_000, held: 25_000 })).data!.status).toBe("covered");
    expect((await callTool(token, "favor_plan", { favor: 25_000 })).data!.status).toBe("too_much");
  });

  it("explains unknown rewards, materials and markets", async () => {
    expect((await callTool(token, "favor_plan", { rewards: [{ itemId: 1 }] })).text).toMatch(/favor_list_rewards/);
    expect((await callTool(token, "favor_plan", { favor: 10, owned: [{ itemId: 1, quantity: 1 }] })).text).toMatch(/favor_list_crates/);
    expect((await callTool(token, "favor_plan", { favor: 10, market: "eu-pvp-horde" })).text).toMatch(/auctions_list_markets/);
  });
});

describe("crafting tools", () => {
  let token: string;
  beforeAll(async () => {
    token = await mintToken();
  });

  it("lists the professions with the source, build and date of the recipes", async () => {
    const { data } = await callTool(token, "crafting_list_professions");
    const professions = data!.professions as { name: string; recipes: number }[];
    expect(professions).toHaveLength(12);
    expect(professions.every((p) => p.recipes > 0)).toBe(true);
    expect(data!.sources).toMatchObject({ game: { build: expect.stringMatching(/^1\./), dated: expect.stringMatching(/^\d{4}-/) }, att: { license: expect.stringMatching(/MIT/) } });
  });

  it("searches recipes by material, profession and skill, within the cap", async () => {
    const { data } = await callTool(token, "crafting_search_recipes", { query: "bolt of runecloth", profession: "Tailoring", skill: 210 });
    const recipes = data!.recipes as { recipeId: number; name: string; skill: number; materials: { name: string; vendorPrice?: { copper: number } }[] }[];
    expect(recipes.map((r) => r.name)).toEqual(expect.arrayContaining(["Bolt of Runecloth", "Runecloth Belt"]));
    expect(recipes.every((r) => r.skill <= 210)).toBe(true);
    expect(recipes.find((r) => r.name === "Runecloth Belt")!.materials.find((m) => m.name === "Rune Thread")).toMatchObject({ quantity: 1, vendorPrice: { copper: 5000 } });

    const all = await callTool(token, "crafting_search_recipes", { limit: CRAFTING_TOOL_LIMITS.recipesMax });
    expect(all.data!.recipes).toHaveLength(CRAFTING_TOOL_LIMITS.recipesMax);
    expect(all.data).toMatchObject({ truncated: true });
    const tooMany = await callTool(token, "crafting_search_recipes", { limit: 500 });
    expect(tooMany.isError || tooMany.error).toBeTruthy();
  });

  it("gives margins within the cap, and a reason where there is none", async () => {
    const { data } = await callTool(token, "crafting_margins", { profession: "Tailoring", limit: CRAFTING_TOOL_LIMITS.marginsMax });
    const crafts = data!.crafts as { margin: { copper: number } | null; why?: string }[];
    expect(crafts).toHaveLength(CRAFTING_TOOL_LIMITS.marginsMax);
    expect(data).toMatchObject({ market: "us-normal-alliance", cutPercent: 5, sampleData: true, priceSources: ["seed"], truncated: true });
    expect(crafts.every((c) => (c.margin === null) === (c.why !== undefined))).toBe(true);
    expect(crafts.some((c) => c.margin !== null)).toBe(true);
    const next = await callTool(token, "crafting_margins", { profession: "Tailoring", limit: 1, offset: 1 });
    expect((next.data!.crafts as unknown[])[0]).toEqual(crafts[1]);
    const wrong = await callTool(token, "crafting_margins", { profession: "Poisons" });
    expect(wrong.isError || wrong.error).toBeTruthy();
  });

  it("prices one recipe down to its materials", async () => {
    const { data } = await callTool(token, "crafting_price_recipe", { recipeId: 18402, crafts: 2 });
    const materials = data!.materials as { name: string; quantity: number; how: string; cost: { copper: number } }[];
    expect(materials.map((m) => [m.name, m.quantity])).toEqual([["Bolt of Runecloth", 6], ["Rune Thread", 2]]);
    expect(materials[1]).toMatchObject({ how: "buy", fromVendor: 2, cost: { copper: 10_000 } });
    expect(data!.materialCost).toEqual({ copper: materials.reduce((sum, m) => sum + m.cost.copper, 0), text: expect.any(String) });
    expect((await callTool(token, "crafting_price_recipe", { recipeId: 1 })).isError).toBe(true);
    expect((await callTool(token, "crafting_price_recipe", { recipeId: 18402, market: "nowhere" })).isError).toBe(true);
  });
});

describe("uploading a scan", () => {
  const market = "us-pvp-alliance";
  const at = Math.floor(Date.now() / 1000) - 3600;
  const scan = (when: number, asks: number[]) =>
    asBytes(
      fakeExport([
        {
          key: "_Alliance",
          lastFullScan: when,
          listings: [
            ...Array.from({ length: 120 }, () => ({ itemId: 900_900, name: "Filler", buyout: 10, seen: when })),
            ...asks.map((buyout) => ({ itemId: 900_001, name: "Tin Whistle", buyout, seen: when })),
          ],
        },
      ]),
    );

  it("needs the upload scope: a token that may only read gets no link", async () => {
    const readOnly = await mintToken();
    const refused = await callTool(readOnly, "auctions_create_upload_link", { market });
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/may only read/);
    expect((await pg.db.execute("SELECT 1 FROM auctions.uploads")).rows).toHaveLength(0);
  });

  it("needs a market it knows, and offers no default", async () => {
    const token = await mintToken("read upload");
    for (const args of [{}, { market: "us-normal" }, { market: "us-normal-neutral" }]) {
      const result = await callTool(token, "auctions_create_upload_link", args);
      expect("error" in result || result.isError).toBe(true);
    }
  });

  it("hands out a link bound to the user, and later says what became of it", async () => {
    const token = await mintToken("read upload offline_access");
    const { data } = await callTool(token, "auctions_create_upload_link", { market });
    const link = data as { uploadId: string; url: string; market: string; check: string; examples: { macOrLinux: string } };
    expect(link.url).toMatch(new RegExp(`^${ORIGIN}/auctions/upload/[\\w-]{43}$`));
    expect(link.market).toBe(market);
    expect(link.examples.macOrLinux).toContain(link.url);
    expect(link.check).toBe(`curl -sS "${link.url}"`);
    const status = async (bearer: string) => (await callTool(bearer, "auctions_get_upload", { uploadId: link.uploadId })).data?.uploads as Record<string, unknown>[] | undefined;
    expect((await status(token))![0]).toMatchObject({ status: "waiting", market });

    // What the web app's endpoint does with the link.
    const claimed = await claimUploadLink(pg.db, link.url.split("/").at(-1)!);
    expect(claimed.userId).toBe(userId);
    await runUpload(pg.db, claimed, scan(at, [500, 700]));
    expect((await status(token))![0]).toMatchObject({ status: "stored", completeScan: true, listings: 122, items: 2 });

    // Reading one's own uploads needs only the read scope; nobody else sees them.
    const mine = await callTool(await mintToken(), "auctions_get_upload", {});
    expect((mine.data!.uploads as { uploadId: string }[]).map((u) => u.uploadId)).toContain(link.uploadId);
    const saved = userId;
    userId = (await pg.db.insert(users).values({ email: "someone-else@example.test" }).returning({ id: users.id }))[0]!.id;
    const other = await mintToken();
    userId = saved;
    expect((await callTool(other, "auctions_get_upload", { uploadId: link.uploadId })).isError).toBe(true);
    expect((await callTool(other, "auctions_get_upload", {})).data!.uploads).toEqual([]);
    expect("error" in (await callTool(token, "auctions_get_upload", { limit: UPLOAD_TOOL_LIMITS.listMax + 1 }))
      || (await callTool(token, "auctions_get_upload", { limit: UPLOAD_TOOL_LIMITS.listMax + 1 })).isError).toBe(true);
  });

  it("gives an item's records from uploads, and none from sample data", async () => {
    const token = await mintToken();
    const { data } = await callTool(token, "auctions_get_item_records", { itemId: 900_001, market });
    expect(data).toMatchObject({
      source: "uploaded scans",
      records: { low: { copper: 500, text: "5s 0c" }, high: { copper: 500 }, fullScans: 1, since: new Date(at * 1000).toISOString() },
    });
    expect((await callTool(token, "auctions_get_item_records", { itemId: 2589 })).data!.records).toBeNull();
    expect((await callTool(token, "auctions_get_item_records", { itemId: 1, market })).isError).toBe(true);
  });
});

describe("making gold with one's own professions", () => {
  const BELT = 18402; // Runecloth Belt, 13856: a trainer's recipe, 3 bolts of 5 Runecloth each and a Rune Thread
  const TUNIC = 18403; // Frostweave Tunic: a drop
  const market = "us-planner-alliance";
  const tailor = [{ profession: "Tailoring", skill: 245 }];
  let stranger: string;
  let pool: ReturnType<typeof createDatabase>["pool"];
  afterAll(() => pool?.end());

  /** Runs with a token of someone else. */
  async function as<T>(id: string, run: () => Promise<T>): Promise<T> {
    const saved = userId;
    userId = id;
    try {
      return await run();
    } finally {
      userId = saved;
    }
  }
  const own = async (token: string) => (await callTool(token, "crafting_get_my_professions")).data as { professions: unknown[]; recipesBeyondTrainers: { recipeId: number }[] };

  beforeAll(async () => {
    pool = createDatabase(pg.url).pool;
    stranger = (await pg.db.insert(users).values({ email: "stranger@example.test" }).returning({ id: users.id }))[0]!.id;
    const made = await pool.query(`
      WITH m AS (INSERT INTO auctions.markets (region, ruleset, faction) VALUES ('us', 'planner', 'alliance') RETURNING id)
      INSERT INTO auctions.scans (market_id, scanned_at, source) SELECT id, now(), 'seed' FROM m RETURNING id, market_id`);
    const scan = made.rows[0] as { id: string; market_id: number };
    for (const [item, price, units] of [[13856, 20_000, 60], [14047, 100, 5000]] as const) {
      await pool.query(`INSERT INTO auctions.item_variants (item_id, suffix_id) VALUES ($1, 0) ON CONFLICT DO NOTHING`, [item]);
      await pool.query(
        `INSERT INTO auctions.scan_item_summaries (scan_id, market_id, scanned_at, item_id, suffix_id, auctions, quantity, min_unit_buyout)
         SELECT id, market_id, scanned_at, $2, 0, 50, $3, $4 FROM auctions.scans WHERE id = $1`,
        [scan.id, item, units, price],
      );
      await pool.query(`INSERT INTO auctions.scan_price_levels (scan_id, item_id, suffix_id, unit_price, quantity) VALUES ($1, $2, 0, $3, $4)`, [scan.id, item, price, units]);
    }
  });

  it("recommends for professions passed along, with where every number comes from", async () => {
    const token = await mintToken();
    const { data } = await callTool(token, "crafting_recommend", { mode: "farm_all", crafts: 5, professions: tailor, market });
    // 75 cloth, looted, would bring 75s less the cut; five threads cost 2g 50s; five belts bring 10g less the cut.
    expect(data).toMatchObject({
      sampleData: true,
      for: { professions: tailor, gathers: ["Loot"] },
      bestOfEachMode: { farm_all: { name: "Runecloth Belt" }, farm_some: null, buy_all: { name: "Runecloth Belt" } },
      worthMaking: [
        {
          recipeId: BELT,
          crafts: 5,
          youPay: { copper: 25_000 },
          saleAfterCut: { copper: 95_000 },
          gain: { copper: 70_000, text: "7g 0s 0c" },
          ownMaterialsWouldSellFor: { copper: 7125 },
          craftingAdds: { copper: 62_875 },
          auctions: 50,
          otherAmounts: [
            { crafts: 1, enoughListedToSellThem: true },
            { crafts: 5, enoughListedToSellThem: true },
            { crafts: 20, enoughListedToSellThem: false },
          ],
        },
      ],
    });
    expect(data!.for).not.toHaveProperty("savedProfessions");
    const [belt] = data!.worthMaking as { materials: { how: string; materials: unknown[] }[] }[];
    expect(belt!.materials[0]!.materials).toEqual([{ itemId: 14047, name: "Runecloth", quantity: 75, how: "gather", cost: { copper: 0, text: "0c" }, by: [{ by: "Loot", skill: "not known" }], wouldSellFor: { copper: 7125, text: "71s 25c" } }]);
    // Nothing they can do makes better use of the cloth, but the belts do.
    expect(data!.sellAsIs).toEqual([]);
  });

  it("refuses professions no character can have, and says what to do when none are known", async () => {
    const token = await mintToken();
    const three = [...tailor, { profession: "Mining", skill: 1 }, { profession: "Alchemy", skill: 1 }];
    expect((await callTool(token, "crafting_recommend", { mode: "buy_all", professions: three, market })).text).toMatch(/at most 2 primary/);
    expect((await callTool(token, "crafting_recommend", { mode: "buy_all", market })).text).toMatch(/No professions saved.*\/crafting/);
    expect((await callTool(token, "crafting_recommend", { mode: "buy_all", professions: tailor, market: "nowhere" })).isError).toBe(true);
  });

  it("saves professions only for a connection that was allowed to", async () => {
    for (const scope of ["read offline_access", "read upload"]) {
      const refused = await callTool(await mintToken(scope), "crafting_set_my_professions", { professions: tailor });
      expect(refused.isError, scope).toBe(true);
      expect(refused.text).toMatch(/may not change your watchlist or professions.*https:\/\/wowforever\.example\.test\/crafting/);
    }
    expect((await pool.query("SELECT 1 FROM crafting.professions")).rows).toHaveLength(0);

    const token = await mintToken("read personal");
    const { data } = await callTool(token, "crafting_set_my_professions", { professions: [...tailor, { profession: "Cooking", skill: 10 }], addRecipes: [TUNIC] });
    expect(data).toMatchObject({ saved: { professions: [{ profession: "Tailoring", skill: 245 }, { profession: "Cooking", skill: 10 }], recipesBeyondTrainers: [{ recipeId: TUNIC }] } });

    // From then on the recommendations use them, also for a connection that only reads.
    const used = (await callTool(await mintToken(), "crafting_recommend", { mode: "buy_all", market })).data!;
    expect(used.for).toMatchObject({ savedProfessions: true, professions: [{ profession: "Tailoring", skill: 245 }, { profession: "Cooking", skill: 10 }] });
  });

  it("saves nothing when any part is wrong", async () => {
    const token = await mintToken("read personal");
    const before = await own(token);
    expect((await callTool(token, "crafting_set_my_professions", { professions: tailor, addRecipes: [1] })).text).toMatch(/Unknown recipe\. Nothing was saved/);
    expect((await callTool(token, "crafting_set_my_professions", { professions: [...tailor, ...tailor], removeRecipes: [TUNIC] })).isError).toBe(true);
    expect(await own(token)).toEqual(before);
  });

  it("shows and changes one's own only, whoever else has some", async () => {
    const mine = await own(await mintToken());
    expect(mine.professions).toHaveLength(2);
    await as(stranger, async () => {
      const theirs = await mintToken("read personal");
      expect(await own(theirs)).toMatchObject({ professions: [], recipesBeyondTrainers: [] });
      expect((await callTool(theirs, "crafting_recommend", { mode: "buy_all", market })).isError).toBe(true);
      await callTool(theirs, "crafting_set_my_professions", { professions: [{ profession: "Mining", skill: 5 }], removeRecipes: [TUNIC] });
      // Naming someone else does nothing: no tool has a user argument.
      const named = await callTool(theirs, "crafting_set_my_professions", { professions: [], userId, user_id: userId });
      expect(named.isError === true || "error" in named || (named.data as { saved: { professions: unknown[] } }).saved.professions.length === 0).toBe(true);
    });
    expect(await own(await mintToken())).toEqual(mine);
  });
});

describe("a connection from the hours when `professions` was a scope", () => {
  it("reads as before, and is told to connect again before it changes anything", async () => {
    const old = await mintToken();
    await pg.db.execute(`UPDATE oauth_access_token SET scopes = '["read", "professions"]' WHERE created_at = (SELECT max(created_at) FROM oauth_access_token)`);
    expect((await callTool(old, "crafting_get_my_professions")).isError).toBe(false);
    for (const [name, args] of [["crafting_set_my_professions", { professions: [] }], ["auctions_watch_item", { itemId: 2589 }]] as const) {
      const refused = await callTool(old, name, args);
      expect(refused.isError, name).toBe(true);
      expect(refused.text).toMatch(/connect it again/);
    }
  });
});

describe("deals and the watchlist", () => {
  const market = "us-roleplay-horde";
  const BARGAIN = 900_101;
  const PLAIN = 900_102;
  const newest = new Date(Date.now() - 20 * 60 * 1000);

  const place = { slug: market, region: "us", ruleset: "roleplay", rulesetId: 3, faction: "horde" } as const;

  async function tokenOf(email: string, scope?: string): Promise<string> {
    const saved = userId;
    const [person] = await pg.db.insert(users).values({ email }).onConflictDoNothing().returning({ id: users.id });
    userId = person?.id ?? (await pg.db.select().from(users)).find((u) => u.email === email)!.id;
    const token = await mintToken(scope);
    userId = saved;
    return token;
  }

  beforeAll(async () => {
    // A week of prices around 10 gold, then one listing at 2.
    const asks = [100_000, 101_000, 102_000, 103_000, 104_000];
    for (let day = 7; day >= 1; day--) {
      const at = new Date(newest.getTime() - day * 24.5 * 3_600_000);
      await writeListings(pg.db, { at, market: place, deals: false, listings: [[BARGAIN, asks], [PLAIN, asks]] });
    }
    await writeListings(pg.db, { at: newest, market: place, listings: [[BARGAIN, [20_000, ...asks]], [PLAIN, asks]] });
    await storeItems(pg.db, [parseItem(BARGAIN, itemRecord({ id: BARGAIN, name: "Made-up Bargain", class: [7, "Trade Goods"], subclass: [9, "Herb"] }))]);
  });

  it("finds deals with what they rest on, within the cap", async () => {
    const token = await mintToken();
    const { data } = await callTool(token, "auctions_find_deals", { market });
    expect(data).toMatchObject({ source: "Blizzard", matches: 1, sort: "most_gain" });
    expect(data).not.toHaveProperty("history");
    expect(data!.deals).toEqual([
      expect.objectContaining({
        item: { id: BARGAIN, name: "Made-up Bargain", nameKnown: true, nameSource: "Blizzard", quality: 1, category: "Trade Goods", requiredLevel: 0 },
        measuredAgainst: "usual_price",
        worth: { copper: 100_000, text: "10g 0s 0c" },
        belowPercent: 80,
        buy: { units: 1, auctions: 1, cost: { copper: 20_000, text: "2g 0s 0c" } },
        gain: { copper: 75_000, text: "7g 50s 0c" },
        history: { days: 7, daysNeeded: 7, usualUnitPrice: { copper: 100_000, text: "10g 0s 0c" } },
      }),
    ]);
    const none = async (args: Record<string, unknown>) => (await callTool(token, "auctions_find_deals", { market, ...args })).data!.matches;
    expect(await none({ measuredAgainst: "vendor_price" })).toBe(0);
    expect(await none({ minGain: 75_001 })).toBe(0);
    expect(await none({ maxCost: 19_999 })).toBe(0);
    expect(await none({ subcategory: "Herb", maxPrice: 20_000 })).toBe(1);
    const over = await callTool(token, "auctions_find_deals", { market, limit: DEAL_TOOL_LIMITS.dealsMax + 1 });
    expect("error" in over || over.isError).toBe(true);
    expect((await callTool(token, "auctions_find_deals", { market: "us-pvp-horde" })).isError).toBe(true);
    const price = (await callTool(token, "auctions_get_item_price", { itemId: PLAIN, market })).data!;
    expect((price.blizzard as { variants: unknown[] }).variants[0]).toMatchObject({ usual: { copper: 100_000, days: 7 } });
  });

  it("changes a watchlist only with the personal scope", async () => {
    const reader = await tokenOf("ada@example.test", "read upload offline_access");
    for (const [name, args] of [
      ["auctions_watch_item", { itemId: BARGAIN, market }],
      ["auctions_unwatch_item", { watchId: "00000000-0000-4000-8000-000000000000" }],
      ["auctions_mark_watchlist_seen", { seenKeys: ["00000000-0000-4000-8000-000000000000.1.0:1"] }],
    ] as const) {
      const refused = await callTool(reader, name, args);
      expect(refused.isError).toBe(true);
      expect(refused.text).toMatch(/may not change your watchlist.*example\.test\/auctions\/watchlist/);
    }
    expect((await callTool(reader, "auctions_get_watchlist", { market })).data).toMatchObject({ watching: 0, watches: [] });
  });

  it("keeps each person's watchlist to themselves, and says once what is new", async () => {
    const ada = await tokenOf("ada@example.test", "read personal");
    const ben = await tokenOf("ben@example.test", "read personal");
    const list = async (token: string) => (await callTool(token, "auctions_get_watchlist", { market })).data as { asOf: string; new: number; qualifying: number; watches: { watchId: string; item: { id: number }; new: boolean; seenKey?: string }[] };

    const added = await callTool(ada, "auctions_watch_item", { itemId: BARGAIN, market });
    expect(added.data!.watch).toMatchObject({ item: { id: BARGAIN }, variant: "any", wants: "any deal", qualifies: true, new: true, deal: { measuredAgainst: "usual_price" } });
    await callTool(ada, "auctions_watch_item", { itemId: PLAIN, market, maxUnitPrice: 50_000 });
    expect((await callTool(ada, "auctions_watch_item", { itemId: 5, market })).isError).toBe(true);

    expect((await list(ben)).watches).toEqual([]);
    const mine = await list(ada);
    expect(mine).toMatchObject({ asOf: newest.toISOString(), new: 1, qualifying: 1, watches: [{ item: { id: BARGAIN } }, { item: { id: PLAIN }, new: false }] });
    const { watchId, seenKey } = mine.watches[0]!;

    // Nobody else can mark it, remove it or see it.
    expect((await callTool(ben, "auctions_mark_watchlist_seen", { seenKeys: [seenKey] })).isError).toBe(true);
    expect((await callTool(ben, "auctions_unwatch_item", { watchId })).isError).toBe(true);
    expect((await list(ada)).new).toBe(1);

    expect((await callTool(ada, "auctions_mark_watchlist_seen", { seenKeys: [seenKey] })).data).toEqual({ seen: 1 });
    expect(await list(ada)).toMatchObject({ new: 0, qualifying: 1 });

    expect((await callTool(ada, "auctions_unwatch_item", { watchId })).data).toEqual({ removed: watchId });
    expect((await list(ada)).watches.map((w) => w.item.id)).toEqual([PLAIN]);
  });
});
