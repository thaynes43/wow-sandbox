import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { users } from "@wow/db";
import { startTestPostgres, type TestPostgres } from "@wow/db/testing";
import { seedSampleData } from "@wow/auctions";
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
import { AUCTION_TOOL_LIMITS } from "./tools/auctions.js";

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

  it("initializes and lists four read-only auctions_ tools", async () => {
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
      "auctions_get_item_history",
      "auctions_get_item_price",
      "auctions_list_markets",
      "auctions_search_items",
    ]);
    expect(tools.every((t) => t.annotations?.readOnlyHint === true)).toBe(true);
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
    const items = data!.items as { name: string; lowestUnitBuyout: { copper: number; text: string } | null }[];
    expect(items.map((i) => i.name)).toContain("Linen Cloth");
    const linen = items.find((i) => i.name === "Linen Cloth")!;
    expect(Number.isInteger(linen.lowestUnitBuyout!.copper)).toBe(true);
    expect(linen.lowestUnitBuyout!.text).toMatch(/c$/);

    const many = await callTool(token, "auctions_search_items", { query: "e", limit: AUCTION_TOOL_LIMITS.searchMax });
    expect((many.data!.items as unknown[]).length).toBeLessThanOrEqual(AUCTION_TOOL_LIMITS.searchMax);
    const tooMany = await callTool(token, "auctions_search_items", { query: "e", limit: 500 });
    expect(tooMany.isError || tooMany.error).toBeTruthy();
  });

  it("returns an item's latest price per variant", async () => {
    const { data } = await callTool(token, "auctions_get_item_price", { itemId: 990001, market: "us-normal-horde" });
    expect((data!.item as { name: string }).name).toBe("Trailworn Cloak");
    expect(data!.market).toBe("us-normal-horde");
    const variants = data!.variants as { suffixName: string; sampleData: boolean; scanAgeHours: number }[];
    const unseen = data!.unseenVariants as unknown[];
    expect(variants.length + unseen.length).toBe(3);
    expect(variants.every((v) => v.sampleData && v.scanAgeHours >= 0)).toBe(true);
  });

  it("returns bounded history", async () => {
    const { data } = await callTool(token, "auctions_get_item_history", { itemId: 2589, days: 45, limit: 7 });
    expect((data!.points as unknown[]).length).toBe(7);
    expect(data!.truncated).toBe(true);
    const tooLong = await callTool(token, "auctions_get_item_history", { itemId: 2589, limit: 10_000 });
    expect(tooLong.isError || tooLong.error).toBeTruthy();
  });

  it("explains unknown markets and items", async () => {
    const market = await callTool(token, "auctions_search_items", { query: "cloth", market: "eu-pvp-horde" });
    expect(market.isError).toBe(true);
    expect(market.text).toMatch(/auctions_list_markets/);
    const item = await callTool(token, "auctions_get_item_price", { itemId: 424242 });
    expect(item.isError).toBe(true);
  });
});
