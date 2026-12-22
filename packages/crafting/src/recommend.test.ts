import { describe, expect, it } from "vitest";
import type { ItemPriceLevels } from "@wow/auctions";
import { findItem, RECIPES, waysToGather, type Profession, type RecipeRow } from "./data/index.js";
import {
  canGather,
  DEEP_MARKET_AUCTIONS,
  gatherKindsOf,
  hasRecipe,
  LISTED_PER_SOLD,
  paysBackAfter,
  recipesInReach,
  recommend,
  type Crafter,
  type Mode,
  type RecommendRequest,
} from "./recommend.js";

// The ranking on made-up recipes and prices. Materials are real items, because
// where they come from is data: Peacebloom and Silverleaf are herbs, Black
// Lotus is a rare find, Runecloth is loot, a Crystal Vial is a vendor good.

const PEACEBLOOM = 2447;
const SILVERLEAF = 765;
const DREAMFOIL = 13463;
const BLACK_LOTUS = 13468;
const RUNECLOTH = 14047;
const EMPTY_VIAL = 3371; // 4 copper at any trade vendor
const MURLOC_EYE = 730; // loot

let nextId = 9_000_001;
const recipe = (makes: number, materials: [number, number][], more: Partial<RecipeRow> = {}): RecipeRow => ({
  id: nextId++,
  name: `Potion ${makes}`,
  profession: "Alchemy",
  makes,
  count: 1,
  materials,
  skill: 1,
  taughtBy: [],
  learned: ["trainer"],
  sources: ["game"],
  ...more,
});

/** Item id to [asking price, units, auctions]. */
type Market = Record<number, [price: number, units: number, auctions?: number]>;
function prices(market: Market, usual: [number, number][] = []) {
  const entries = Object.entries(market).map(([id, row]) => [Number(id), ...row] as const);
  return {
    levels: entries.map(([itemId, unitPrice, quantity]): ItemPriceLevels => ({ itemId, suffixId: 0, asOf: new Date("2026-12-22T20:00:00Z"), source: "seed", levels: [{ unitPrice, quantity }] })),
    auctions: new Map(entries.map(([id, , units, auctions]) => [id, auctions ?? Math.min(units, 100)])),
    usual: new Map(usual),
  };
}

const skilled = (professions: Partial<Record<Profession, number>>, recipes: number[] = []): Crafter => ({
  professions: Object.entries(professions).map(([profession, skill]) => ({ profession: profession as Profession, skill })),
  recipes,
});
const alchemist = skilled({ Alchemy: 300 });
const herbalist = skilled({ Alchemy: 300, Herbalism: 300 });

const run = (recipes: RecipeRow[], market: Market, who: Crafter, request: Partial<RecommendRequest> & { mode: Mode }, usual?: [number, number][]) =>
  recommend(prices(market, usual), who, { crafts: 1, ...request }, { recipes });

describe("the three ways", () => {
  const potion = recipe(900_001, [[PEACEBLOOM, 2], [EMPTY_VIAL, 1]]);
  const mixed = recipe(900_002, [[PEACEBLOOM, 2], [BLACK_LOTUS, 1], [EMPTY_VIAL, 1]]);
  const market: Market = { 900_001: [1000, 500], 900_002: [10_000, 500], [PEACEBLOOM]: [100, 5000], [BLACK_LOTUS]: [5000, 500] };

  it("farm everything: pays the vendor only, and crafting adds what is left over the herbs' own price", () => {
    const { ready } = run([potion, mixed], market, herbalist, { mode: "farm_all" });
    // A rare find is nothing to go out for, so the second potion is not possible this way.
    expect(ready.map((r) => r.recipe.makes)).toEqual([900_001]);
    // Sale 950 after the cut, 4 for the vial. Two herbs would bring 200 less 10.
    expect(ready[0]).toMatchObject({ cost: 4, worth: 190, margin: 946, adds: 756 });
  });

  it("farm some: gathers what the skills allow and buys the rest", () => {
    const { ready } = run([potion, mixed], market, herbalist, { mode: "farm_some" });
    // The first one needs nothing from other players, so it belongs to the first way only.
    expect(ready.map((r) => r.recipe.makes)).toEqual([900_002]);
    expect(ready[0]).toMatchObject({ cost: 5004, worth: 190, margin: 4496, adds: 4306 });
    expect(ready[0]!.materials.map((m) => m.how)).toEqual(["gather", "buy", "buy"]);
  });

  it("buy everything: pays for all of it", () => {
    const { ready, sellAsIs } = run([potion, mixed], market, herbalist, { mode: "buy_all" });
    expect(ready.map((r) => [r.recipe.makes, r.cost, r.adds])).toEqual([
      [900_002, 5204, 4296],
      [900_001, 204, 746],
    ]);
    expect(sellAsIs).toEqual([]);
  });

  it("without the gathering skill there is nothing to farm", () => {
    expect(run([potion], market, alchemist, { mode: "farm_all" }).ready).toEqual([]);
    expect(run([mixed], market, alchemist, { mode: "farm_some" }).ready).toEqual([]);
    expect(run([mixed], market, skilled({ Alchemy: 300, Herbalism: 300 }), { mode: "farm_some", gather: ["Loot"] }).ready).toEqual([]);
  });

  it("walks up the listings for a batch", () => {
    const levels = prices({ 900_001: [1000, 500] });
    levels.levels.push({ itemId: PEACEBLOOM, suffixId: 0, asOf: new Date(), source: "seed", levels: [{ unitPrice: 10, quantity: 10 }, { unitPrice: 100, quantity: 100 }] });
    const at = (crafts: number) => recommend(levels, alchemist, { mode: "buy_all", crafts }, { recipes: [potion] }).ready[0]!;
    expect([1, 5, 20].map((n) => at(n).cost)).toEqual([20 + 4, 100 + 20, 100 + 3000 + 80]);
  });
});

describe("the ranking", () => {
  const herbs: Market = { [PEACEBLOOM]: [100, 5000] };
  const from = (makes: number, more: Partial<RecipeRow> = {}) => recipe(makes, [[PEACEBLOOM, 1]], more);

  it("puts what crafting adds first, not the highest price or percentage", () => {
    const dear = recipe(900_010, [[PEACEBLOOM, 90]]); // 9000 in, 11400 out
    const result = run([from(900_011), dear, from(900_012)], { ...herbs, 900_010: [12_000, 100], 900_011: [1000, 100], 900_012: [2000, 100] }, alchemist, { mode: "buy_all" });
    expect(result.ready.map((r) => [r.recipe.makes, r.adds])).toEqual([
      [900_010, 2400],
      [900_012, 1800],
      [900_011, 850],
    ]);
  });

  it("leaves a thin market out, however much it asks", () => {
    const market: Market = {
      ...herbs,
      900_010: [99_990_000, 1],
      900_011: [99_990_000, DEEP_MARKET_AUCTIONS - 1],
      // One seller with a big stack is still one auction.
      900_012: [99_990_000, 5000, 1],
      900_013: [1000, DEEP_MARKET_AUCTIONS],
    };
    const result = run([from(900_010), from(900_011), from(900_012), from(900_013)], market, alchemist, { mode: "buy_all" });
    expect(result.ready.map((r) => r.recipe.makes)).toEqual([900_013]);
    // One and two auctions have no margin at all; the 19 are counted as too few.
    expect(result.tooFewListed).toBe(1);
  });

  it("wants four listed for each one in the batch", () => {
    const market: Market = { ...herbs, 900_010: [1000, 20 * LISTED_PER_SOLD - 1], 900_011: [500, 20 * LISTED_PER_SOLD] };
    const at = (crafts: number) => run([from(900_010), from(900_011)], market, alchemist, { mode: "buy_all", crafts }).ready.map((r) => r.recipe.makes);
    expect(at(5)).toEqual([900_010, 900_011]);
    expect(at(20)).toEqual([900_011]);
  });

  it("leaves out what has no price: the result, a material, or a gathered material to compare with", () => {
    const unlisted = recipe(900_010, [[SILVERLEAF, 1]]);
    const market: Market = { 900_010: [1_000_000, 500] };
    for (const mode of ["buy_all", "farm_all", "farm_some"] as const) expect(run([unlisted, from(900_011)], market, herbalist, { mode }), mode).toMatchObject({ ready: [], toLearn: [], tooFewListed: 0 });
  });

  it("counts a spike at the usual price", () => {
    const market: Market = { ...herbs, 900_010: [500_000, 200], 900_011: [2000, 200] };
    const result = run([from(900_010), from(900_011)], market, alchemist, { mode: "buy_all" }, [[900_010, 1000]]);
    expect(result.ready.map((r) => [r.recipe.makes, r.adds])).toEqual([
      [900_011, 1800],
      [900_010, 850],
    ]);
    expect(result.ready[1]!.sale).toMatchObject({ unitPrice: 1000, askingNow: 500_000 });
  });

  it("leaves out a loss and a gain that the next price change would eat", () => {
    // 1000 in. 1053 sells for 1000 after the cut, 1157 for 1099, 1158 for 1100.
    const ten = (makes: number) => recipe(makes, [[PEACEBLOOM, 10]]);
    const market: Market = { ...herbs, 900_010: [900, 100], 900_011: [1053, 100], 900_012: [1157, 100], 900_013: [1158, 100] };
    expect(run([900_010, 900_011, 900_012, 900_013].map(ten), market, alchemist, { mode: "buy_all" }).ready.map((r) => [r.recipe.makes, r.adds])).toEqual([[900_013, 100]]);
  });

  it("makes a recipe with a cooldown once, whatever the batch", () => {
    const daily = from(900_010, { cooldown: 86_400 });
    expect(run([daily], { ...herbs, 900_010: [5000, 100] }, alchemist, { mode: "buy_all", crafts: 20 }).ready[0]).toMatchObject({ crafts: 1, makes: 1, adds: 4650 });
  });

  it("has the same order every time when two add the same", () => {
    const twins = [from(900_010, { name: "B" }), from(900_011, { name: "A" })];
    const market: Market = { ...herbs, 900_010: [1000, 100], 900_011: [1000, 100] };
    expect(run(twins, market, alchemist, { mode: "buy_all" }).ready.map((r) => r.recipe.name)).toEqual(["A", "B"]);
    expect(run([...twins].reverse(), market, alchemist, { mode: "buy_all" }).ready.map((r) => r.recipe.name)).toEqual(["A", "B"]);
  });
});

describe("selling the materials as they are", () => {
  const potion = recipe(900_001, [[PEACEBLOOM, 1]]);
  const market = (asks: number): Market => ({ 900_001: [asks, 500], [PEACEBLOOM]: [500, 5000], [DREAMFOIL]: [3000, 5000], [MURLOC_EYE]: [50, 5000], [SILVERLEAF]: [9000, 10], [BLACK_LOTUS]: [90_000, 5000] });

  it("is the advice when crafting with them brings less", () => {
    // The herb brings 475; the potion 380.
    const { ready, sellAsIs } = run([potion], market(400), herbalist, { mode: "farm_all" });
    expect(ready).toEqual([]);
    // The dearest first. Too few Silverleaf are listed, and a Black Lotus is luck.
    expect(sellAsIs.map((r) => r.itemId)).toEqual([DREAMFOIL, PEACEBLOOM, MURLOC_EYE]);
    expect(sellAsIs[1]!.sale).toMatchObject({ unitPrice: 500, net: 9500 });
  });

  it("is not when a craft adds to them", () => {
    const { ready, sellAsIs } = run([potion], market(2000), herbalist, { mode: "farm_all" });
    expect(ready[0]).toMatchObject({ worth: 475, margin: 1900, adds: 1425 });
    expect(sellAsIs.map((r) => r.itemId)).toEqual([DREAMFOIL, MURLOC_EYE]);
  });

  it("follows the skill and what they go out for", () => {
    const beginner = skilled({ Alchemy: 300, Herbalism: 269 });
    expect(run([], market(400), beginner, { mode: "farm_all" }).sellAsIs.map((r) => r.itemId)).toEqual([PEACEBLOOM, MURLOC_EYE]);
    expect(run([], market(400), herbalist, { mode: "farm_all", gather: ["Herbalism"] }).sellAsIs.map((r) => r.itemId)).toEqual([DREAMFOIL, PEACEBLOOM]);
  });
});

describe("which recipes someone has", () => {
  const market: Market = { [PEACEBLOOM]: [100, 5000], 900_001: [1000, 500], 900_002: [2000, 500], 900_003: [3000, 500], 900_004: [4000, 500], 2553: [30_000, 3] };
  const taught = recipe(900_001, [[PEACEBLOOM, 1]]);
  // Item 2553 is Recipe: Elixir of Minor Agility.
  const dropped = recipe(900_002, [[PEACEBLOOM, 1]], { learned: ["drop"], taughtBy: [2553] });
  const special = recipe(900_003, [[PEACEBLOOM, 1]], { spec: "Transmutation" });
  const tooHard = recipe(900_004, [[PEACEBLOOM, 1]], { skill: 200 });
  const all = [taught, dropped, special, tooHard];
  const who = (skill: number, recipes: number[] = []) => run(all, market, skilled({ Alchemy: skill }, recipes), { mode: "buy_all" });
  const made = (list: { recipe: RecipeRow }[]) => list.map((r) => r.recipe.makes);

  it("takes a trainer's recipe for granted at the right skill, and no other", () => {
    expect(made(who(100).ready)).toEqual([900_001]);
    expect(made(who(100).toLearn)).toEqual([900_003, 900_002]);
    expect(made(who(200).ready)).toEqual([900_004, 900_001]);
  });

  it("says where to get the others and when they have paid for themselves", () => {
    const [transmute, elixir] = who(100).toLearn;
    expect(transmute!.learn).toMatchObject({ ways: ["trainer"], spec: "Transmutation", auction: null, favor: null });
    expect(elixir!.learn).toMatchObject({ ways: ["drop"], auction: { itemId: 2553, price: 30_000, listed: 3 } });
    expect(elixir!.adds).toBe(1800);
    expect(paysBackAfter(elixir!)).toBe(17);
    expect(paysBackAfter(transmute!)).toBeNull();
  });

  it("moves a marked recipe to the ones they have, but only at the skill it needs", () => {
    const marked = who(100, [dropped.id, tooHard.id]);
    expect(made(marked.ready)).toEqual([900_002, 900_001]);
    expect(marked.ready[0]).not.toHaveProperty("learn");
    expect(hasRecipe(skilled({ Tailoring: 300 }, [dropped.id]), dropped)).toBe(false);
  });

  it("makes materials only with recipes they have", () => {
    const smelt = recipe(900_020, [[PEACEBLOOM, 1]], { learned: ["drop"] });
    const sword = recipe(900_021, [[900_020, 1]]);
    const levels: Market = { [PEACEBLOOM]: [10, 5000], 900_020: [500, 500], 900_021: [2000, 500] };
    const how = (recipes: number[]) => run([smelt, sword], levels, skilled({ Alchemy: 300 }, recipes), { mode: "buy_all" }).ready.find((r) => r.recipe === sword)!.materials[0]!.how;
    expect(how([])).toBe("buy");
    expect(how([smelt.id])).toBe("make");
  });

  it("gives a favor reward's cost", () => {
    const reward = RECIPES.find((r) => r.learned.includes("favor") && r.profession === "Alchemy")!;
    const levels: Market = Object.fromEntries([...reward.materials.map(([id]): [number, [number, number]] => [id, [10, 9000]]), [reward.makes!, [100_000, 500]]]);
    const found = recommend(prices(levels), alchemist, { mode: "buy_all", crafts: 1 }).toLearn.find((r) => r.recipe === reward)!;
    expect(found.learn!.favor!.favor).toBeGreaterThan(0);
  });
});

describe("what someone can gather", () => {
  it("follows their professions and skill; loot needs none", () => {
    expect(gatherKindsOf(alchemist)).toEqual(["Loot"]);
    expect(gatherKindsOf(skilled({ Herbalism: 1, Enchanting: 1, Tailoring: 300 }))).toEqual(["Herbalism", "Enchanting", "Loot"]);
    const can = canGather(skilled({ Herbalism: 100 }));
    expect([PEACEBLOOM, DREAMFOIL, RUNECLOTH, EMPTY_VIAL].map(can)).toEqual([true, false, true, false]);
  });

  it("is never something rare, seasonal, from a dungeon, or of unknown origin", () => {
    const can = canGather(skilled({ Herbalism: 300, Mining: 300, Skinning: 300, Fishing: 300, Enchanting: 300 }));
    const allowed = [...new Set(RECIPES.flatMap((r) => r.materials.map(([id]) => id)))].filter(can);
    expect(allowed.length).toBeGreaterThan(150);
    for (const id of allowed) expect(waysToGather(id).some((w) => !w.rare && !w.where), findItem(id)!.name).toBe(true);
    expect(can(BLACK_LOTUS)).toBe(false);
  });

  it("keeps recipes in reach to their professions and skill", () => {
    const reach = recipesInReach(skilled({ Tailoring: 50, Cooking: 1 }));
    expect(new Set(reach.map((r) => r.profession))).toEqual(new Set(["Tailoring", "Cooking"]));
    expect(reach.every((r) => r.skill! <= (r.profession === "Tailoring" ? 50 : 1) && r.learned.length > 0)).toBe(true);
    expect(recipesInReach(skilled({}))).toEqual([]);
  });
});
