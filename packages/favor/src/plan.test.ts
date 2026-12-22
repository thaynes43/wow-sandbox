import { afterEach, describe, expect, it } from "vitest";
import { PRICE_LEVEL_LIMITS, type ItemPriceLevels } from "@wow/auctions";
import { CRATES, LIMITS, MATERIALS, PLAN_LIMITS, REWARDS, searchRewards } from "./data/index.js";
import { FAVOR_ITEM_IDS, rewardLines } from "./items.js";
import { planFavor, pricedItemIds, SIMPLE_EXTRA_PERCENT, type PlanRequest } from "./plan.js";

// Real crates and rewards, made-up prices.

const NOW = new Date("2030-01-02T12:00:00Z");
const EARLIER = new Date("2030-01-02T06:00:00Z");
const listed = (itemId: number, levels: [unitPrice: number, quantity: number][], asOf = NOW): ItemPriceLevels => ({
  itemId,
  suffixId: 0,
  asOf,
  source: "blizzard",
  levels: levels.map(([unitPrice, quantity]) => ({ unitPrice, quantity })),
});
const id = (name: string): number => {
  const found = [...CRATES, ...MATERIALS, ...REWARDS].find((x) => x.name === name);
  if (!found) throw new Error(`no ${name}`);
  return found.itemId;
};
const want = (names: string[], rest: Partial<PlanRequest> = {}): PlanRequest => ({
  faction: "alliance",
  rewards: names.map((name) => ({ itemId: id(name), quantity: 1 })),
  ...rest,
});

const TEXTILES = id("Waylaid Crate: Apprentice Textiles"); // 5 favor: 40 Linen Cloth or 20 Light Leather
const INGOTS = id("Waylaid Crate: Apprentice Ingots"); // 10 favor: 20 Copper Bar, 20 Tin Bar or 10 Bronze Bar
const ARTISAN = id("Waylaid Crate: Artisan Fabrics"); // 40 favor, level 35
const LINEN = id("Linen Cloth");
const COPPER = id("Copper Bar");
const BELT = "Plans: Guard's Chain Belt"; // 30 favor

// A textiles crate costs 100 + 40 x 15 = 700 for 5 favor. An ingots crate costs
// 300 + 20 x 20 = 700 for 10 favor twice, then 1,300.
const PRICES = [
  listed(TEXTILES, [[100, 50]]),
  listed(LINEN, [[15, 5_000]], EARLIER),
  listed(INGOTS, [[300, 2], [900, 20]]),
  listed(COPPER, [[20, 1_000]]),
];

describe("a plan", () => {
  it("says what to buy, fill and hand in, and what it costs", () => {
    const { status, plan, favorNeeded, favorToEarn, rewards } = planFavor(want([BELT]), PRICES);
    expect({ status, favorNeeded, favorToEarn }).toEqual({ status: "ready", favorNeeded: 30, favorToEarn: 30 });
    expect(rewards[0]).toMatchObject({ name: BELT, favor: 30, vendor: { name: "Stondry Darkhammer" } });
    // Three ingots crates: 300 + 300 + 900 for the crates, 60 bars at 20.
    expect(plan).toMatchObject({ crateCount: 3, favorFromCrates: 30, favorLeft: 0, cost: 1_500 + 1_200, days: null, oldestPrice: NOW });
    expect(plan!.crates).toEqual([
      expect.objectContaining({
        itemId: INGOTS,
        count: 3,
        favorEach: 10,
        favorConfirmed: true,
        fills: [expect.objectContaining({ itemId: COPPER, name: "Copper Bar", crates: 3, perCrate: 20, quantity: 60 })],
      }),
    ]);
    expect(plan!.purchases).toEqual([
      expect.objectContaining({ itemId: INGOTS, role: "crate", bought: 3, cost: 1_500, unitFrom: 300, unitTo: 900 }),
      expect.objectContaining({ itemId: COPPER, role: "material", bought: 60, cost: 1_200, unitFrom: 20, unitTo: 20 }),
    ]);
  });

  it("hands in crates of one rank and colour as one item", () => {
    const parts = id("Waylaid Crate: Apprentice Parts");
    const { plan } = planFavor(want([BELT]), [
      listed(INGOTS, [[1, 1]]),
      listed(COPPER, [[1, 500]]),
      listed(parts, [[1, 2]]),
      listed(id("Copper Tube"), [[1, 500]]),
    ]);
    expect(plan!.crates).toHaveLength(2);
    expect(plan!.handIn).toEqual([
      { itemId: 248770, name: "Sealed Apprentice Crate", quality: 2, count: 3, favor: 30, favorConfirmed: true },
    ]);
  });

  it("takes the Horde's vendor and item for the Horde", () => {
    const { rewards } = planFavor({ ...want(["Azeroth Commerce Authority Tabard"]), faction: "horde" }, PRICES);
    expect(rewards[0]).toMatchObject({ name: "Durotar Supply and Logistics Tabard", itemId: 262764, vendor: { name: "Gishah" } });
  });

  it("counts held favor and says when nothing is left to earn", () => {
    expect(planFavor(want([BELT], { held: 20 }), PRICES).plan).toMatchObject({ favorFromCrates: 10, favorLeft: 0 });
    expect(planFavor(want([BELT], { held: 30 }), PRICES)).toMatchObject({ status: "covered", plan: null, favorToEarn: 0 });
  });

  it("leaves over what the last crate gives beyond the target", () => {
    const { plan } = planFavor({ faction: "alliance", rewards: [], favor: 12 }, [PRICES[2]!, PRICES[3]!]);
    expect(plan).toMatchObject({ crateCount: 2, favorFromCrates: 20, favorLeft: 8 });
  });

  it("uses owned crates and materials first", () => {
    const { plan } = planFavor(want([BELT], { owned: [{ itemId: INGOTS, quantity: 2 }, { itemId: COPPER, quantity: 30 }] }), PRICES);
    expect(plan!.purchases).toEqual([
      expect.objectContaining({ itemId: INGOTS, owned: 2, bought: 1, cost: 300 }),
      expect.objectContaining({ itemId: COPPER, owned: 30, bought: 30, cost: 600 }),
    ]);
  });

  it("leaves out crates the character cannot open", () => {
    const cheapArtisan = [...PRICES, listed(ARTISAN, [[1, 50]]), listed(id("Bolt of Runecloth"), [[1, 500]])];
    expect(planFavor(want([BELT]), cheapArtisan).plan!.crates[0]).toMatchObject({ itemId: ARTISAN, favorConfirmed: true });
    expect(planFavor(want([BELT], { level: 34 }), cheapArtisan).plan!.crates[0]!.itemId).toBe(INGOTS);
  });
});

describe("the first crates", () => {
  it("count the quest favor and still need one crate", () => {
    const { plan } = planFavor(want([BELT], { firstCrates: true }), PRICES);
    expect(plan).toMatchObject({ crateCount: 1, favorFromFirstCrates: 50, favorLeft: 5 + 50 - 30 });
  });

  it("count the second quest only when the plan is sure to hand in four crates", () => {
    const small = planFavor({ faction: "alliance", rewards: [], favor: 100, firstCrates: true }, PRICES).plan!;
    expect(small.favorFromCrates).toBe(50);
    const large = planFavor({ faction: "alliance", rewards: [], favor: 300, firstCrates: true }, [
      listed(TEXTILES, [[100, 500]]),
      listed(LINEN, [[10, 50_000]]),
    ]).plan!;
    expect(large).toMatchObject({ favorFromCrates: 225, favorFromFirstCrates: 75, favorLeft: 0 });
  });
});

describe("what cannot be bought", () => {
  it("says so when there are no prices", () => {
    const result = planFavor(want([BELT]), []);
    expect(result).toMatchObject({ status: "no_prices", plan: null, favorReachable: 0, priceSources: [] });
    expect(result.notListed).toHaveLength(30);
    // Prices for materials alone are no help.
    expect(planFavor(want([BELT]), [listed(LINEN, [[1, 5_000]])]).status).toBe("no_prices");
  });

  it("does not use a crate whose contents nobody lists, or the other way round", () => {
    const result = planFavor(want([BELT]), [listed(INGOTS, [[1, 50]]), listed(LINEN, [[1, 5_000]])]);
    expect(result).toMatchObject({ status: "short", plan: null, favorReachable: 0 });
    expect(result.notListed.map((c) => c.itemId)).toEqual(expect.arrayContaining([INGOTS, TEXTILES]));
  });

  it("plans as far as the listings reach and says how far", () => {
    const result = planFavor(want([BELT]), [listed(INGOTS, [[1, 2]]), listed(COPPER, [[1, 500]])]);
    expect(result).toMatchObject({ status: "short", favorReachable: 20 });
    expect(result.plan).toMatchObject({ crateCount: 2, favorLeft: -10 });
  });

  describe("when only the cheapest price levels were read", () => {
    // As many levels as are ever read: one unit each, ever dearer.
    const capped = (itemId: number) => listed(itemId, Array.from({ length: PRICE_LEVEL_LIMITS.levelsPerVariant }, (_, i) => [i + 1, 1] as [number, number]));
    const plan = (prices: ItemPriceLevels[]) => planFavor({ faction: "alliance", rewards: [], favor: 6_000 }, prices);

    it("does not claim that too little is listed", () => {
      // 500 crates read, 600 needed, and there may be more.
      expect(plan([capped(INGOTS), listed(COPPER, [[1, 50_000]])])).toMatchObject({ status: "short", favorReachable: 5_000, moreMayBeListed: true });
      // The same with materials: 500 bars fill 25 crates.
      expect(plan([listed(INGOTS, [[1, 900]]), capped(COPPER)])).toMatchObject({ status: "short", favorReachable: 250, moreMayBeListed: true });
    });

    it("still says so when something else runs out", () => {
      // However many crates there are, the bars fill only ten.
      expect(plan([capped(INGOTS), listed(COPPER, [[1, 200]])])).toMatchObject({ status: "short", favorReachable: 100, moreMayBeListed: false });
      expect(plan([listed(INGOTS, [[1, 9]]), listed(COPPER, [[1, 50_000]])])).toMatchObject({ status: "short", moreMayBeListed: false });
    });

    it("is not mentioned when the plan covers everything", () => {
      const ready = planFavor(want([BELT]), [capped(INGOTS), listed(COPPER, [[1, 50_000]])]);
      expect(ready).toMatchObject({ status: "ready", moreMayBeListed: false });
      // 500 linen fill 12 crates for 60 favor, short of the 70 aimed for, but
      // twelve crates also bring the second quest: 60 + 50 + 25 covers 120.
      const withQuests = planFavor({ faction: "alliance", rewards: [], favor: 120, firstCrates: true }, [listed(TEXTILES, [[1, 900]]), capped(LINEN)]);
      expect(withQuests).toMatchObject({ status: "ready", moreMayBeListed: false, plan: { favorFromCrates: 60, favorFromFirstCrates: 75, favorLeft: 15 } });
    });
  });

  it("limits what is left to earn, not what the rewards cost", () => {
    const favor = PLAN_LIMITS.favor + 5_000;
    const statusWith = (held: number) => planFavor({ faction: "alliance", rewards: [], favor, held }, PRICES).status;
    expect(statusWith(4_999)).toBe("too_much");
    expect(statusWith(5_000)).toBe("short");
    expect(statusWith(favor)).toBe("covered");
  });

  it("asks for a choice, and refuses absurd amounts", () => {
    expect(planFavor(want([]), PRICES).status).toBe("nothing_chosen");
    expect(planFavor({ faction: "alliance", rewards: [], favor: PLAN_LIMITS.favor + 1 }, PRICES).status).toBe("too_much");
  });
});

describe("simple against cheapest", () => {
  // Two ingots crates cost 210,000 each, the third 10,000 + 20 x dearCopper.
  // Two textiles crates cost 114,000 each, more of them far more.
  const prices = (dearCopper: number) => [
    listed(INGOTS, [[10_000, 50]]),
    listed(COPPER, [[10_000, 40], [dearCopper, 1_000]]),
    listed(TEXTILES, [[10_000, 50]]),
    listed(LINEN, [[2_600, 80], [9_000, 5_000]]),
  ];

  it("stays with one kind of crate for a small extra cost and shows the cheapest when it saves a gold", () => {
    const result = planFavor(want([BELT]), prices(11_500));
    expect(result.plan).toMatchObject({ cost: 660_000, crates: [{ itemId: INGOTS, count: 3 }] });
    expect(result.cheapest).toMatchObject({ cost: 648_000, crates: [{ itemId: TEXTILES, count: 2 }, { itemId: INGOTS, count: 2 }] });
    expect(result.extraCost).toBe(12_000);
    expect(result.plan!.cost).toBeLessThanOrEqual(result.cheapest!.cost * (1 + SIMPLE_EXTRA_PERCENT / 100));
  });

  it("only mentions a small saving", () => {
    const result = planFavor(want([BELT]), prices(11_000));
    expect(result).toMatchObject({ plan: { cost: 650_000 }, extraCost: 2_000, cheapest: null });
  });

  it("mixes when one kind alone costs too much more", () => {
    const result = planFavor(want([BELT]), prices(30_000));
    expect(result.plan!.crates).toHaveLength(2);
    expect(result).toMatchObject({ cheapest: null, extraCost: 0 });
  });
});

describe("an unconfirmed favor amount", () => {
  const crate = CRATES.find((c) => c.itemId === INGOTS)!;
  afterEach(() => void (crate.favorStatus = "confirmed"));
  it("is marked on the crate and the hand-in", () => {
    crate.favorStatus = "unconfirmed";
    const { plan } = planFavor(want([BELT]), PRICES);
    expect(plan!.crates.map((c) => c.favorConfirmed)).toEqual([false]);
    expect(plan!.handIn.map((h) => h.favorConfirmed)).toEqual([false]);
  });
});

describe("a daily limit", () => {
  afterEach(() => void (LIMITS.cratesPerDay = null));
  it("turns into days once the data file names one", () => {
    LIMITS.cratesPerDay = 2;
    expect(planFavor(want([BELT]), PRICES).plan).toMatchObject({ crateCount: 3, days: 2 });
  });
});

describe("rewards players can also sell", () => {
  const schematic = "Schematic: SAF-T Tabs";
  it("show what buying them outright asks", () => {
    const request = want([schematic, BELT]);
    expect(pricedItemIds(request)).toContain(id(schematic));
    expect(pricedItemIds(want([BELT]))).toHaveLength(CRATES.length + MATERIALS.length);
    const { rewards } = planFavor(request, [...PRICES, listed(id(schematic), [[5_000, 1]])]);
    expect(rewards[0]!.onAuctionHouse).toEqual({ cost: 5_000, asOf: NOW });
    expect(rewards[1]!.onAuctionHouse).toBeUndefined();
    expect(planFavor(request, PRICES).rewards[0]!.onAuctionHouse).toBeNull();
  });
});

it("costs what its shopping list costs, for every reward on its own", () => {
  // Prices for everything, made up from the item ids.
  const prices = [...CRATES, ...MATERIALS].map((x) => listed(x.itemId, [[50 + (x.itemId % 97), 40], [90 + (x.itemId % 211), 4_000]]));
  for (const reward of REWARDS) {
    const result = planFavor({ faction: "alliance", rewards: [{ itemId: reward.itemId, quantity: 1 }] }, prices);
    expect(result.status, reward.name).toBe("ready");
    expect(result.plan!.purchases.reduce((sum, p) => sum + p.cost, 0), reward.name).toBe(result.plan!.cost);
    expect(result.plan!.favorLeft, reward.name).toBeGreaterThanOrEqual(0);
    expect(result.plan!.favorLeft, reward.name).toBeLessThan(40);
  }
});

describe("searching rewards", () => {
  it("filters by profession and words", () => {
    expect(searchRewards({ profession: "Cooking" })).toHaveLength(6);
    expect(searchRewards({ profession: "none" }).map((r) => r.kind)).toEqual(["tool", "tool", "tabard", "toy", "pet", "mount"]);
    expect(searchRewards({ query: " chain  BELT " }).every((r) => r.name.endsWith("Chain Belt"))).toBe(true);
    expect(searchRewards({ query: "chain belt" })).toHaveLength(5);
    expect(searchRewards({ query: "mount" }).map((r) => r.name)).toContain("Reins of the Pack Kodo");
  });

  it("finds a reward by what it does", () => {
    const lines = { 250364: "Drink to gain 9 Agility. Made up.", 251366: "Waist · Mail · +2 Agility", 250996: null };
    expect(searchRewards({ query: "agility", lines }).map((r) => r.itemId)).toEqual(
      expect.arrayContaining([250364, 251366]),
    );
    expect(searchRewards({ query: "waist agility", lines }).map((r) => r.itemId)).toEqual([251366]);
    expect(searchRewards({ profession: "Alchemy", query: "agility", lines }).map((r) => r.itemId)).toEqual([250364]);
    expect(searchRewards({ query: "null", lines })).toEqual([]);
  });
});

describe("what the rewards do", () => {
  it("is asked for every item the section shows, rewards first, each once", () => {
    expect(new Set(FAVOR_ITEM_IDS).size).toBe(FAVOR_ITEM_IDS.length);
    expect(FAVOR_ITEM_IDS.slice(0, 2)).toEqual([REWARDS[0]!.itemId, REWARDS[1]!.itemId]);
    const shown = [...REWARDS.flatMap((r) => [r.itemId, r.hordeItemId ?? r.itemId]), ...CRATES.flatMap((c) => [c.itemId, c.sealedItemId, ...c.fills.map((f) => f.itemId)])];
    expect(shown.filter((id) => !FAVOR_ITEM_IDS.includes(id))).toEqual([]);
  });

  it("is one line each, null without a record at Blizzard, and absent when there is nothing to say", () => {
    const thing = { id: 1, name: "Made-up Thing" };
    const lines = rewardLines(
      new Map([
        [1, { ...thing, effects: ["Use: Glows."] }],
        [2, { ...thing, recipe: { item: { ...thing, slot: "Feet", stats: ["+3 Agility"] }, materials: [] } }],
        [3, null],
        [4, { ...thing, slot: "Tabard" }],
      ]),
    );
    expect(lines).toEqual({ 1: "Glows.", 2: "Feet · +3 Agility", 3: null });
  });
});
