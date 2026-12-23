import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { QUOTE_LIMITS, runUpload, seedSampleData, startUpload } from "@wow/auctions";
import { asBytes, fakeExport, type FakeListing } from "@wow/auctions/testing";
import { writeListings } from "@wow/auctions/testing/market";
import { users } from "@wow/db";
import { startTestPostgres, type TestPostgres } from "@wow/db/testing";
import { createMcpServer } from "./server.js";

// auctions_price_quantity from listings to answer: an Auctioneer export for one
// market, Blizzard's listings for another. The amounts at 27, 28, 30, 3790 and
// 3795 copper are those of GitHub issue 21; every other number is made up.

const BRUISEWEED = 2453;
const DREAMFOIL = 13463;
const CLOAK = 900_101;
const BELT = 900_102;
const TWINS = [900_201, 900_202];
const RARE = 900_300;
const BEAR = 13_901;
const OWL = 13_902;

const HOUR = 3600_000;
const scanAt = new Date(Math.floor(Date.now() / 1000) * 1000 - 2 * HOUR);
const blizzardAt = new Date(Date.now() - HOUR);

let pg: TestPostgres;
let client: Client;

/** Lots as a scan holds them: units, and the buyout of the whole lot. */
const lots = (itemId: number, name: string, unit: number, ...sizes: number[]): FakeListing[] =>
  sizes.map((count) => ({ itemId, name, count, buyout: unit * count, seen: scanAt.getTime() / 1000 - 5 }));
const gear = (itemId: number, name: string, bonus: number | null, ...buyouts: number[]): FakeListing[] =>
  buyouts.map((buyout) => ({ itemId, name, ...(bonus ? { bonusIds: [bonus] } : {}), buyout, minBid: 5, seen: scanAt.getTime() / 1000 - 5 }));

beforeAll(async () => {
  process.env.SITE_URL = "https://wowforever.example.test";
  pg = await startTestPostgres();
  const [user] = await pg.db.insert(users).values({ email: "quote@example.test" }).returning({ id: users.id });
  const listings: FakeListing[] = [
    // Dear lots first: the order of the file does not matter.
    ...lots(BRUISEWEED, "Bruiseweed", 45, 200, 200),
    ...lots(BRUISEWEED, "Bruiseweed", 30, 20, 200, 1, 294),
    ...lots(BRUISEWEED, "Bruiseweed", 28, 60, 7),
    ...lots(BRUISEWEED, "Bruiseweed", 27, 5, 1),
    ...lots(DREAMFOIL, "Dreamfoil", 3795, 200, 200, 172),
    ...lots(DREAMFOIL, "Dreamfoil", 3790, 200, 190),
    ...gear(CLOAK, "Trailworn Cloak of the Bear", BEAR, 9000, 7000),
    ...gear(CLOAK, "Trailworn Cloak of the Owl", OWL, 500),
    ...gear(BELT, "Trailworn Belt of the Owl", OWL, 800, 900),
    ...TWINS.flatMap((id) => gear(id, "Twin Shirt", null, 100)),
    // Bid only: nobody can buy it, so it is not for sale at a price.
    { itemId: RARE, name: "Rare Thing", minBid: 100, seen: scanAt.getTime() / 1000 - 5 },
    ...lots(900_900, "Filler", 10, ...Array.from({ length: 120 }, () => 1)),
  ];
  const upload = await startUpload(pg.db, { userId: user!.id, market: "us-normal-horde" });
  const stored = await runUpload(pg.db, upload, asBytes(fakeExport([{ key: "_Horde", listings, lastFullScan: scanAt.getTime() / 1000 }])));
  expect(stored).toMatchObject({ status: "stored", complete: true });
  await writeListings(pg.db, {
    at: blizzardAt,
    listings: [[CLOAK, [8000, 8500], BEAR], [CLOAK, [600], OWL]],
    goods: [[BRUISEWEED, [[50, 41], [10, 40], [30, 41]]]],
  });

  const [here, there] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "test", version: "0" });
  await createMcpServer(pg.db).connect(there);
  await client.connect(here);
});

afterAll(async () => {
  await client?.close();
  await pg?.stop();
});

interface Line {
  item?: { id: number; name: string };
  status: string;
  [key: string]: unknown;
}
interface Answer {
  items: Line[];
  [key: string]: unknown;
}

async function call(args: Record<string, unknown>) {
  const result = (await client.callTool({ name: "auctions_price_quantity", arguments: args })) as { isError?: boolean; content: { text: string }[] };
  const text = result.content[0]!.text;
  return { isError: result.isError === true, text };
}
async function quote(items: unknown[], more: Record<string, unknown> = {}): Promise<Answer> {
  const { isError, text } = await call({ market: "us-normal-horde", items, ...more });
  expect(isError, text).toBe(false);
  return JSON.parse(text) as Answer;
}

describe("pricing a quantity", () => {
  it("answers what 400 Dreamfoil cost and what is listed at each price, in one call and by name", async () => {
    const answer = await quote([{ item: "dreamfoil", quantity: 400 }, { item: BRUISEWEED, quantity: 410 }]);
    expect(answer).toMatchObject({
      market: "us-normal-horde",
      source: "uploaded scan",
      sampleData: false,
      dataAt: scanAt.toISOString(),
      total: { copper: 1_516_050 + 12_148 },
      totalIsComplete: true,
    });
    expect(answer.dataAgeHours).toBeCloseTo(2, 0);
    expect(answer.note).toMatch(/not sale prices/);
    const [dreamfoil, bruiseweed] = answer.items;
    expect(dreamfoil).toMatchObject({
      item: { id: DREAMFOIL, name: "Dreamfoil" },
      status: "available",
      quantity: 400,
      listed: 962,
      units: 400,
      missing: 0,
      cost: { copper: 1_516_050, text: "151g 60s 50c" },
      highestUnitPrice: { copper: 3795 },
      prices: [
        { copper: 3790, text: "37s 90c", listed: 390, buy: 390 },
        { copper: 3795, text: "37s 95c", listed: 572, buy: 10 },
      ],
      pricesNotShown: null,
    });
    expect(bruiseweed).toMatchObject({
      status: "available",
      listed: 988,
      cost: { copper: 12_148 },
      prices: [
        { copper: 27, listed: 6, buy: 6 },
        { copper: 28, listed: 67, buy: 67 },
        { copper: 30, listed: 515, buy: 337 },
        { copper: 45, listed: 400, buy: 0 },
      ],
    });
  });

  it("gives Blizzard as the source where its data is the newest", async () => {
    const answer = await quote([{ item: BRUISEWEED, quantity: 60 }], { market: undefined });
    expect(answer).toMatchObject({ market: "us-normal-alliance", source: "Blizzard", dataAt: blizzardAt.toISOString(), total: { copper: 10 * 40 + 50 * 41 } });
    expect(answer.items[0]).toMatchObject({ listed: 90, prices: [{ copper: 40, listed: 10, buy: 10 }, { copper: 41, listed: 80, buy: 50 }] });
  });

  it("takes too little stock and nothing listed for answers", async () => {
    const answer = await quote([
      { item: BRUISEWEED, quantity: 1000 },
      { item: "Rare Thing", quantity: 1 },
      { item: DREAMFOIL, quantity: 1 },
    ]);
    expect(answer.items.map((i) => i.status)).toEqual(["short", "not_listed", "available"]);
    const all = 6 * 27 + 67 * 28 + 515 * 30 + 400 * 45;
    expect(answer.items[0]).toMatchObject({ quantity: 1000, listed: 988, units: 988, missing: 12, cost: { copper: all } });
    expect(answer.items[1]).toMatchObject({ item: { id: RARE, name: "Rare Thing" }, quantity: 1 });
    expect(answer.items[1]).not.toHaveProperty("cost");
    expect(answer).toMatchObject({ total: { copper: all + 3790 }, totalIsComplete: false });
  });

  it("never adds up variants of gear, nor picks one", async () => {
    const answer = await quote([
      { item: CLOAK, quantity: 3 },
      { item: CLOAK, suffixId: BEAR, quantity: 3 },
      { item: CLOAK, suffixId: 13_999, quantity: 1 },
      { item: "Trailworn Belt", quantity: 2 },
    ]);
    const [open, bear, gone, belt] = answer.items;
    const listed = [
      { suffixId: BEAR, variant: "of the Bear", listed: 2, lowestUnitPrice: { copper: 7000 } },
      { suffixId: OWL, variant: "of the Owl", listed: 1, lowestUnitPrice: { copper: 500 } },
    ];
    expect(open).toMatchObject({ status: "choose_variant", item: { name: "Trailworn Cloak" }, variants: listed });
    expect(open).not.toHaveProperty("cost");
    expect(bear).toMatchObject({ status: "short", suffixId: BEAR, variant: "of the Bear", listed: 2, missing: 1, cost: { copper: 16_000 } });
    expect(gone).toMatchObject({ status: "not_listed", suffixId: 13_999, variants: listed });
    // The only variant listed is no choice, and the answer names it.
    expect(belt).toMatchObject({ status: "available", suffixId: OWL, variant: "of the Owl", cost: { copper: 1700 } });
  });

  it("prices the same thing asked for twice as one purchase", async () => {
    const answer = await quote([
      { item: DREAMFOIL, quantity: 300 },
      { item: BELT, quantity: 1 },
      { item: "Dreamfoil", quantity: 100 },
      { item: BELT, suffixId: OWL, quantity: 1 },
    ]);
    expect(answer.items.map((i) => [i.item!.id, i.quantity, (i.cost as { copper: number }).copper])).toEqual([
      [DREAMFOIL, 400, 1_516_050],
      [BELT, 2, 1700],
    ]);
  });

  it("asks which item is meant instead of guessing", async () => {
    const answer = await quote([
      { item: "Twin Shirt", quantity: 1 },
      { item: "Dreamf", quantity: 1 },
      { item: 900_999, quantity: 1 },
      { item: "No Such Thing", quantity: 1 },
    ]);
    const ids = (line: Line) => (line.similar as { id: number }[]).map((s) => s.id);
    expect(answer.items.map((i) => [i.status, i.asked])).toEqual([
      ["choose_item", "Twin Shirt"],
      ["unknown_item", "Dreamf"],
      ["unknown_item", 900_999],
      ["unknown_item", "No Such Thing"],
    ]);
    expect(ids(answer.items[0]!).sort()).toEqual(TWINS);
    expect(ids(answer.items[1]!)).toEqual([DREAMFOIL]);
    expect(answer).toMatchObject({ total: { copper: 0 }, totalIsComplete: false });
  });

  it("is bounded, and says when prices are cut", async () => {
    const cut = await quote([{ item: BRUISEWEED, quantity: 410 }], { prices: 2 });
    expect(cut.items[0]).toMatchObject({
      cost: { copper: 12_148 },
      prices: [{ copper: 27 }, { copper: 28 }],
      pricesNotShown: { prices: 2, listed: 915, buy: 337 },
    });
    const items = Array.from({ length: QUOTE_LIMITS.items + 1 }, () => ({ item: BRUISEWEED, quantity: 1 }));
    expect((await call({ items })).isError).toBe(true);
    expect((await call({ items: [] })).isError).toBe(true);
    expect((await call({ items: items.slice(1), prices: QUOTE_LIMITS.prices + 1 })).isError).toBe(true);
    expect((await call({ items: [{ item: BRUISEWEED, quantity: 0 }] })).isError).toBe(true);
  });

  it("refuses a market it does not know or has no prices for, and marks sample data", async () => {
    const items = [{ item: DREAMFOIL, quantity: 1 }];
    expect(await call({ items, market: "us-pvp-horde" })).toMatchObject({ isError: true, text: expect.stringMatching(/Unknown market/) as string });
    await pg.db.execute("INSERT INTO auctions.markets (region, ruleset, faction) VALUES ('us', 'pvp', 'horde')");
    expect(await call({ items, market: "us-pvp-horde" })).toMatchObject({ isError: true, text: "US PvP Horde has no auction prices yet." });
  });
});

describe("on the sample data", () => {
  it("says that it is made up", async () => {
    const seeded = await startTestPostgres();
    try {
      await seedSampleData(seeded.db);
      const [here, there] = InMemoryTransport.createLinkedPair();
      const agent = new Client({ name: "test", version: "0" });
      await createMcpServer(seeded.db).connect(there);
      await agent.connect(here);
      const result = (await agent.callTool({ name: "auctions_price_quantity", arguments: { items: [{ item: 2589, quantity: 5 }] } })) as { content: { text: string }[] };
      expect(JSON.parse(result.content[0]!.text)).toMatchObject({ source: "sample data", sampleData: true, items: [{ item: { name: "Linen Cloth" } }] });
      await agent.close();
    } finally {
      await seeded.stop();
    }
  });
});
