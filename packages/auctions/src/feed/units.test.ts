import { describe, expect, it } from "vitest";
import { FeedConfigError, parseHouses, readFeedConfig } from "./config.js";
import { parseItem } from "./items.js";
import { rankingPrices, Summarizer, weightedMedian } from "./summarize.js";

// Made-up listings and ids throughout.

const KEY = { BLIZZARD_CLIENT_ID: "client-id", BLIZZARD_CLIENT_SECRET: "client-secret" };

describe("FEED_HOUSES", () => {
  it("maps each market to its house", () => {
    expect(parseHouses("us-normal-alliance=4001")).toEqual([
      { slug: "us-normal-alliance", region: "us", ruleset: "normal", rulesetId: 2, faction: "alliance", houseId: 4001 },
    ]);
    const two = parseHouses(" us-normal-alliance=4001 , eu-roleplay-pvp-horde=4002 ");
    expect(two.map((m) => [m.slug, m.rulesetId, m.houseId])).toEqual([
      ["us-normal-alliance", 2, 4001],
      ["eu-roleplay-pvp-horde", 15, 4002],
    ]);
  });

  it("has no default and refuses anything malformed", () => {
    for (const raw of [undefined, "", "   "]) expect(() => parseHouses(raw)).toThrow(/not set/);
    for (const raw of [
      "us-normal-alliance",
      "us-normal-alliance=",
      "us-normal-alliance=0",
      "us-normal-alliance=-4",
      "us-normal-alliance=12a",
      "us-normal-alliance=FILL_IN",
      "us-normal-blackwater=4001",
      "us-normal=4001",
      "US-normal-alliance=4001",
      "us-normal-alliance=4001,",
    ]) {
      expect(() => parseHouses(raw), raw).toThrow(FeedConfigError);
    }
    expect(() => parseHouses("xx-normal-alliance=4001")).toThrow(/unknown region/);
    expect(() => parseHouses("us-hardcore-alliance=4001")).toThrow(/unknown ruleset/);
    expect(() => parseHouses("us-normal-alliance=4001,us-normal-alliance=4002")).toThrow(/twice/);
    expect(() => parseHouses("us-normal-alliance=4001,us-pvp-alliance=4001")).toThrow(/two markets/);
  });

  it("trims the key and refuses a missing one", () => {
    const config = readFeedConfig({ FEED_HOUSES: "us-normal-alliance=4001", BLIZZARD_CLIENT_ID: " client-id\n", BLIZZARD_CLIENT_SECRET: "secret " });
    expect(config.clientId).toBe("client-id");
    expect(config.clientSecret).toBe("secret");
    expect(() => readFeedConfig({ FEED_HOUSES: "us-normal-alliance=4001" })).toThrow(/must both be set/);
    expect(() => readFeedConfig({ FEED_HOUSES: "us-normal-alliance=4001", BLIZZARD_CLIENT_ID: "a b", BLIZZARD_CLIENT_SECRET: "c" })).toThrow(
      /whitespace/,
    );
    expect(() => readFeedConfig({ ...KEY })).toThrow(/FEED_HOUSES/);
  });

  it("checks the tuning values", () => {
    const config = readFeedConfig({ FEED_HOUSES: "us-normal-alliance=4001", ...KEY });
    expect(config).toMatchObject({ minListings: 1000, minRatio: 0.5, ratioGraceHours: 3, nameBudget: 2500, namePauseMs: 50 });
    expect(readFeedConfig({ FEED_HOUSES: "us-normal-alliance=4001", ...KEY, FEED_RATIO_GRACE_HOURS: "6" }).ratioGraceHours).toBe(6);
    for (const bad of ["0", "-1", "two", "721"]) {
      expect(() => readFeedConfig({ FEED_HOUSES: "us-normal-alliance=4001", ...KEY, FEED_RATIO_GRACE_HOURS: bad }), bad).toThrow(
        /FEED_RATIO_GRACE_HOURS/,
      );
    }
    expect(() => readFeedConfig({ FEED_HOUSES: "us-normal-alliance=4001", ...KEY, FEED_MIN_RATIO: "2" })).toThrow(/between 0 and 1/);
    expect(() => readFeedConfig({ FEED_HOUSES: "us-normal-alliance=4001", ...KEY, FEED_NAME_BUDGET: "-1" })).toThrow(/whole number/);
  });
});

/** Too few auctions for the ranking prices (ADR-006). */
const unranked = { thirdUnitBuyout: null, middleUnitBuyout: null };

describe("summary", () => {
  it("ranks a variant by its third-cheapest and middle auction, from five auctions with a buyout", () => {
    expect(rankingPrices([5, 1, 3, 2])).toEqual(unranked);
    expect(rankingPrices([50, 10, 30, 20, 40])).toEqual({ thirdUnitBuyout: 30, middleUnitBuyout: 30 });
    expect(rankingPrices([100, 9, 9, 9, 2, 80, 90, 1])).toEqual({ thirdUnitBuyout: 9, middleUnitBuyout: 9 });
    const s = new Summarizer();
    s.addAuctions([...[1, 2, 3, 4].map((buyout) => ({ item: { id: 900001 }, buyout, quantity: 1 })), { item: { id: 900001 }, bid: 1, quantity: 1 }]);
    expect(s.finish().rows[0]).toMatchObject({ auctions: 5, ...unranked });
  });

  it("keys a listing by item id and bonus id, with per-unit prices", () => {
    const s = new Summarizer();
    s.addAuctions([
      { id: 1, item: { id: 900001 }, buyout: 500, quantity: 1 },
      { id: 2, item: { id: 900001 }, buyout: 300, quantity: 1 },
      { id: 3, item: { id: 900001, bonus_lists: [7001] }, buyout: 900, quantity: 1 },
      { id: 4, item: { id: 900001, bonus_lists: [7001], modifiers: [{ type: 28, value: 5 }], context: 14 }, buyout: 700, quantity: 1 },
      { id: 5, item: { id: 900002 }, bid: 40, quantity: 1 },
    ]);
    const out = s.finish();
    expect(out.rows).toEqual([
      { itemId: 900001, suffixId: 0, auctions: 2, quantity: 2, minUnitBuyout: 300, medianUnitBuyout: 300, ...unranked },
      { itemId: 900001, suffixId: 7001, auctions: 2, quantity: 2, minUnitBuyout: 700, medianUnitBuyout: 700, ...unranked },
      { itemId: 900002, suffixId: 0, auctions: 1, quantity: 1, minUnitBuyout: null, medianUnitBuyout: null, ...unranked },
    ]);
    expect(out).toMatchObject({ auctionCount: 5, commodityCount: 0, bidOnly: 1, invalid: 0, multiBonus: 0 });
  });

  it("weights the commodity median by units", () => {
    const s = new Summarizer();
    s.addCommodities([
      { id: 10, item: { id: 900010 }, quantity: 1, unit_price: 10 },
      { id: 11, item: { id: 900010 }, quantity: 200, unit_price: 25 },
      { id: 12, item: { id: 900010 }, quantity: 5, unit_price: 90 },
    ]);
    const [row] = s.finish().rows;
    expect(row).toEqual({ itemId: 900010, suffixId: 0, auctions: 3, quantity: 206, minUnitBuyout: 10, medianUnitBuyout: 25, ...unranked });
  });

  it("leaves out an auction with more than one bonus id on purpose, and counts it", () => {
    const s = new Summarizer();
    s.addAuctions([
      { item: { id: 900001, bonus_lists: [7001, 7002] }, buyout: 100, quantity: 1 },
      { item: { id: 900001, bonus_lists: [7001] }, buyout: 100, quantity: 1 },
    ]);
    const out = s.finish();
    expect(out.multiBonus).toBe(1);
    expect(out.rows).toHaveLength(1);
  });

  it("counts malformed listings instead of storing them", () => {
    const s = new Summarizer();
    s.addAuctions([null, {}, { item: { id: 0 }, quantity: 1 }, { item: { id: 900001 }, quantity: 0 }, { item: { id: 900001 }, quantity: 1, buyout: -5 }]);
    s.addCommodities([{ item: { id: 900010 }, quantity: 1 }, { item: { id: 900010 }, quantity: 1, unit_price: 1.5 }]);
    const out = s.finish();
    expect(out.invalid).toBe(7);
    expect(out.rows).toEqual([]);
  });

  it("takes the lower middle unit", () => {
    expect(weightedMedian([], [])).toBeNull();
    expect(weightedMedian([5], [1])).toBe(5);
    expect(weightedMedian([5, 9], [1, 1])).toBe(5);
    expect(weightedMedian([9, 5, 7], [1, 1, 1])).toBe(7);
    expect(weightedMedian([1, 100], [1, 3])).toBe(100);
  });
});

describe("item names", () => {
  it("reads the name and quality, and treats anything else as not found", () => {
    expect(parseItem(900001, { id: 900001, name: "Made-up Cloth", quality: { type: "UNCOMMON" } })).toMatchObject({
      itemId: 900001,
      found: true,
      name: "Made-up Cloth",
      quality: 2,
      details: { id: 900001, name: "Made-up Cloth", quality: 2 },
    });
    expect(parseItem(900001, { id: 900001, name: " Made-up\u0000 Cloth\n" }).name).toBe("Made-up Cloth");
    expect(parseItem(900001, { id: 900002, name: "Other" }).found).toBe(false);
    expect(parseItem(900001, { id: 900001, name: "" }).found).toBe(false);
    expect(parseItem(900001, null).found).toBe(false);
  });
});
