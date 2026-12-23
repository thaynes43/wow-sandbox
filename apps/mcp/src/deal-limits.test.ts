import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { WATCH_LIMITS } from "@wow/auctions";
import { parseItem, storeItems } from "@wow/auctions/feed";
import { itemRecord } from "@wow/auctions/testing";
import { writeListings, type Listing } from "@wow/auctions/testing/market";
import { users } from "@wow/db";
import { startTestPostgres, type TestPostgres } from "@wow/db/testing";
import { createMcpServer } from "./server.js";

// GitHub issues 19 and 20: a price per unit holds for every unit of a deal, and
// an agent's "seen" covers what its user was told and nothing else. All prices
// are made up. How a token becomes a person is tested in mcp.test.ts.

const PELT = 900_201;
const BLADE = 900_202;
const CLOTH = 900_203;
const RING = 900_204;
const HOUR = 3_600_000;
const start = Date.now() - 6 * HOUR;

interface WatchView {
  watchId: string;
  item: { id: number };
  new: boolean;
  matches?: { suffixId: number; variant: string; unitPrice: { copper: number }; new: boolean }[];
  moreMatches?: number;
  seenKey?: string;
}
interface Agent {
  call(name: string, args?: Record<string, unknown>): Promise<{ isError: boolean; text: string; data: Record<string, unknown> }>;
  watch(itemId: number, maxUnitPrice?: number): Promise<WatchView>;
  list(args?: Record<string, unknown>): Promise<WatchView[]>;
  seen(...seenKeys: (string | undefined)[]): ReturnType<Agent["call"]>;
  /** The items with something new for this person. */
  fresh(): Promise<number[]>;
}

let pg: TestPostgres;
let ada: Agent;
let ben: Agent;
const clients: Client[] = [];

/** An agent connected for a person, with what the token check would have found. */
async function agent(userId: string): Promise<Agent> {
  const [here, there] = InMemoryTransport.createLinkedPair();
  const send = here.send.bind(here);
  here.send = (message, options) => send(message, { ...options, authInfo: { token: "t", clientId: "c", scopes: ["read", "personal"], extra: { user: { userId } } } });
  const client = new Client({ name: "test", version: "0" });
  clients.push(client);
  await createMcpServer(pg.db).connect(there);
  await client.connect(here);
  const call: Agent["call"] = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as { text: string }[])[0]!.text;
    return { isError: result.isError === true, text, data: result.isError ? {} : JSON.parse(text) };
  };
  const list: Agent["list"] = async (args) => (await call("auctions_get_watchlist", args)).data.watches as WatchView[];
  return {
    call,
    list,
    watch: async (itemId, maxUnitPrice) => (await call("auctions_watch_item", { itemId, ...(maxUnitPrice ? { maxUnitPrice } : {}) })).data.watch as WatchView,
    seen: (...seenKeys) => call("auctions_mark_watchlist_seen", { seenKeys }),
    fresh: async () => (await list()).filter((w) => w.new).map((w) => w.item.id).sort(),
  };
}

const data = (hour: number, listings: Listing[]) => writeListings(pg.db, { at: new Date(start + hour * HOUR), listings });

beforeAll(async () => {
  process.env.SITE_URL = "https://wowforever.example.test";
  pg = await startTestPostgres();
});
afterAll(async () => {
  for (const client of clients) await client.close();
  await pg?.stop();
});
beforeEach(async () => {
  await pg.db.execute("TRUNCATE users, auctions.api_snapshots CASCADE");
  const made = await pg.db.insert(users).values([{ email: "ada@example.test" }, { email: "ben@example.test" }]).returning({ id: users.id });
  [ada, ben] = (await Promise.all(made.map((user) => agent(user.id)))) as [Agent, Agent];
});

describe("a price per unit", () => {
  beforeEach(async () => {
    await storeItems(pg.db, [
      parseItem(PELT, itemRecord({ id: PELT, name: "Made-up Pelt", sell: 900 })),
      parseItem(CLOTH, itemRecord({ id: CLOTH, name: "Made-up Cloth", sell: 900 })),
    ]);
    await data(0, [[PELT, [100, 200]], [CLOTH, [150]]]);
  });

  it("holds for every unit of a deal", async () => {
    const found = async (args: Record<string, unknown>) => {
      const deals = (await ada.call("auctions_find_deals", { sort: "price_low_first", ...args })).data.deals as Record<string, unknown>[];
      return deals.map((deal) => (deal.item as { id: number }).id);
    };
    expect(await found({})).toEqual([PELT, CLOTH]);
    expect(await found({ maxPrice: 149 })).toEqual([]);
    expect(await found({ maxPrice: 150 })).toEqual([CLOTH]);
    expect(await found({ maxPrice: 199 })).toEqual([CLOTH]);
    expect(await found({ maxPrice: 200 })).toEqual([PELT, CLOTH]);
    expect(await found({ maxCost: 299 })).toEqual([CLOTH]);
    expect(await found({ maxCost: 300 })).toEqual([PELT, CLOTH]);
  });

  it("is told for both ends of a deal, with the gain of the whole", async () => {
    const [deal] = (await ada.call("auctions_find_deals", { query: "pelt", maxPrice: 200 })).data.deals as Record<string, unknown>[];
    expect(deal).toMatchObject({ unitPrice: { copper: 100 }, upToUnitPrice: { copper: 200 }, buy: { units: 2, cost: { copper: 300 } }, gain: { copper: 1_500 } });
  });
});

describe("saying what the user was told", () => {
  /** Issue 20's market: a bargain that qualifies, and a watch whose target is too low. */
  const listings: Listing[] = [[BLADE, [20_000]], [CLOTH, [100_000]], [RING, [500]]];
  beforeEach(async () => {
    await data(0, listings);
    await ada.watch(BLADE, 25_000);
    await ada.watch(CLOTH, 50_000);
  });

  it("leaves new what qualifies since, in the very same data", async () => {
    const [bargain, ...rest] = await ada.list({ onlyQualifying: true });
    expect([bargain!.item.id, rest]).toEqual([BLADE, []]);
    // Another client of the same person raises a target and adds a watch.
    await ada.watch(CLOTH, 100_000);
    await ada.watch(RING, 500);
    expect(await ada.fresh()).toEqual([BLADE, CLOTH, RING]);

    expect((await ada.seen(bargain!.seenKey)).data).toEqual({ seen: 1 });
    expect(await ada.fresh()).toEqual([CLOTH, RING]);
    // The same call again, as after a lost answer.
    expect((await ada.seen(bargain!.seenKey)).data).toEqual({ seen: 1 });
    expect(await ada.fresh()).toEqual([CLOTH, RING]);
  });

  it("covers a changed target only as far as it was shown", async () => {
    const before = await ada.list();
    expect(before.map((w) => [w.item.id, w.seenKey !== undefined])).toEqual([[BLADE, true], [CLOTH, false]]);
    await ada.watch(BLADE, 30_000);
    await ada.watch(CLOTH, 100_000);
    await ada.seen(...before.flatMap((w) => w.seenKey ?? []));
    expect(await ada.fresh()).toEqual([CLOTH]);
  });

  it("clears everything new when nothing changed in between", async () => {
    await ada.watch(CLOTH, 100_000);
    const all = await ada.list();
    expect((await ada.seen(...all.map((w) => w.seenKey))).data).toEqual({ seen: 2 });
    expect(await ada.fresh()).toEqual([]);
  });

  it("still counts when newer data came first, and hides nothing in it", async () => {
    await ada.watch(CLOTH, 100_000);
    const told = (await ada.list()).map((w) => w.seenKey);
    await data(1, [[BLADE, [20_000]], [CLOTH, [90_000]]]);
    expect((await ada.seen(...told)).data).toEqual({ seen: 2 });
    expect(await ada.fresh()).toEqual([CLOTH]);
  });

  it("names every variant that qualifies, and covers only the named ones", async () => {
    const many = WATCH_LIMITS.named + 1;
    await data(1, Array.from({ length: many }, (_, i): Listing => [RING, [100 + i], 7001 + i]));
    const ring = await ada.watch(RING, 1_000);
    expect(ring.matches).toHaveLength(WATCH_LIMITS.named);
    expect(ring.matches![0]).toEqual({ suffixId: 7001, variant: "Bonus 7001", unitPrice: { copper: 100, text: "1s 0c" }, new: true });
    expect(ring.moreMatches).toBe(1);
    expect((await ada.seen(ring.seenKey)).data).toEqual({ seen: WATCH_LIMITS.named });
    const [next] = await ada.list({ onlyQualifying: true });
    expect(next).toMatchObject({ item: { id: RING }, new: true, matches: [{ suffixId: 7000 + many, new: true }, ...Array.from({ length: WATCH_LIMITS.named - 1 }, () => ({ new: false }))] });
    await ada.seen(next!.seenKey);
    expect(await ada.fresh()).toEqual([]);
  });

  it("touches nobody else's, whatever the key says", async () => {
    const [adas] = await ada.list();
    const refused = await ben.seen(adas!.seenKey);
    expect(refused.isError).toBe(true);
    expect(await ada.fresh()).toEqual([BLADE]);
  });

  it("refuses a key that was changed, says what stays new, and is bounded", async () => {
    const [{ seenKey }] = (await ada.list()) as [WatchView];
    // A digit lost on the way would hide everything from 20 silver up.
    for (const wrong of [seenKey!.slice(0, -1), `${seenKey}0`, seenKey!.replace(/\.\d+\./, ".999999."), "seen", ""]) {
      expect((await ada.seen(wrong)).text, wrong).toMatch(/Nothing was marked as seen.*auctions_get_watchlist/);
    }
    expect(await ada.fresh()).toEqual([BLADE]);
    for (const args of [[], Array(WATCH_LIMITS.perPerson + 1).fill(seenKey), ["1".repeat(500)]]) expect((await ada.seen(...args)).isError).toBe(true);
    expect(await ada.fresh()).toEqual([BLADE]);
    expect((await ada.seen(seenKey, "seen")).data).toMatchObject({ seen: 1, notSeen: 1, why: expect.stringMatching(/stay new/) });
  });

  it("tells an agent that still sends only a time what to do, and marks nothing", async () => {
    const { data: answer } = await ada.call("auctions_get_watchlist");
    const refused = await ada.call("auctions_mark_watchlist_seen", { asOf: answer.asOf, market: "us-normal-alliance" });
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/Nothing was marked as seen.*needs seenKeys.*Call auctions_get_watchlist/);
    expect(await ada.fresh()).toEqual([BLADE]);
  });
});
