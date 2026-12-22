import { describe, expect, it } from "vitest";
import type { ItemPriceLevels, PriceLevel } from "@wow/auctions";
import { createCalculator, MIN_AUCTIONS, pricedItems, sortCrafts, type CraftSettings, type PricedCraft } from "./calculate.js";
import { findRecipe, RECIPES, type RecipeRow } from "./data/index.js";

// Made-up recipes, items (ids 90xxxx) and prices.

const ORE = 900001;
const BAR = 900002;
const FLUX = 900003;
const SWORD = 900004;
const GEM = 900005;
const HILT = 900006;

let nextId = 1;
const recipe = (makes: number | null, materials: [number, number][], more: Partial<RecipeRow> = {}): RecipeRow => ({
  id: nextId++,
  name: `Recipe ${makes}`,
  profession: "Blacksmithing",
  makes,
  count: 1,
  materials,
  skill: 1,
  taughtBy: [],
  learned: ["trainer"],
  sources: ["game"],
  ...more,
});
const listed = (itemId: number, levels: [unitPrice: number, quantity: number][], suffixId = 0): ItemPriceLevels => ({
  itemId,
  suffixId,
  asOf: new Date("2026-12-22T20:00:00Z"),
  source: "seed",
  levels: levels.map(([unitPrice, quantity]): PriceLevel => ({ unitPrice, quantity })),
});
const auctions = (...counts: [number, number][]) => new Map(counts);
const FLUX_VENDOR: CraftSettings["vendorGood"] = (id) => (id === FLUX ? { itemId: FLUX, name: "Flux", copper: 100 } : undefined);

const smelt = recipe(BAR, [[ORE, 2]], { name: "Smelt", profession: "Mining" });
const sword = recipe(SWORD, [[BAR, 5], [FLUX, 1]], { name: "Sword" });

function price(target: RecipeRow, levels: ItemPriceLevels[], more: { auctions?: Map<number, number>; settings?: CraftSettings; crafts?: number } = {}): PricedCraft {
  const settings = { recipes: [smelt, sword], vendorGood: FLUX_VENDOR, cutPercent: 5, ...more.settings };
  return createCalculator({ levels, auctions: more.auctions ?? auctions([SWORD, 10]) }, settings).price(target, more.crafts);
}

describe("material cost", () => {
  it("walks up the listings for the whole amount", () => {
    const result = price(sword, [listed(BAR, [[10, 2], [20, 2], [50, 9]]), listed(SWORD, [[1000, 10]])]);
    expect(result.materials[0]).toMatchObject({ how: "buy", quantity: 5, cost: 2 * 10 + 2 * 20 + 50, fromAuctions: 5, fromVendor: 0 });
    expect(result.cost).toBe(110 + 100);
  });

  it("takes the vendor's price for a vendor good, and a cheaper listing before it", () => {
    const flux = (levels: ItemPriceLevels[]) => price(recipe(SWORD, [[FLUX, 3]]), levels).materials[0];
    expect(flux([])).toMatchObject({ how: "buy", cost: 300, fromVendor: 3, fromAuctions: 0 });
    expect(flux([listed(FLUX, [[60, 1], [100, 5], [900, 50]])])).toMatchObject({ cost: 260, fromVendor: 2, fromAuctions: 1, auctionCost: 60, vendorCost: 200 });
  });

  it("makes a material when that is cheaper, and says with what", () => {
    const result = price(sword, [listed(ORE, [[3, 100]]), listed(BAR, [[10, 50]]), listed(SWORD, [[1000, 10]])]);
    expect(result.materials[0]).toMatchObject({ how: "make", cost: 30, crafts: 5, leftOver: 0 });
    expect(result.materials[0]).toMatchObject({ recipe: { name: "Smelt" }, materials: [{ itemId: ORE, quantity: 10, cost: 30 }] });
    expect(result.cost).toBe(130);
  });

  it("buys when buying is not dearer, and makes when nothing is listed", () => {
    const bars = (levels: ItemPriceLevels[]) => price(sword, levels).materials[0];
    expect(bars([listed(ORE, [[5, 100]]), listed(BAR, [[10, 50]])])).toMatchObject({ how: "buy", cost: 50 });
    expect(bars([listed(ORE, [[5, 100]])])).toMatchObject({ how: "make", cost: 50 });
  });

  it("pays for a whole craft when a material comes in batches", () => {
    const batch = recipe(HILT, [[ORE, 4]], { count: 3 });
    const result = price(recipe(SWORD, [[HILT, 4]]), [listed(ORE, [[10, 100]])], { settings: { recipes: [batch] } });
    expect(result.materials[0]).toMatchObject({ how: "make", crafts: 2, leftOver: 2, cost: 80 });
  });

  it("counts on the fewest when a craft gives a varying number", () => {
    const varies = recipe(HILT, [[ORE, 1]], { count: 2, range: [1, 3] });
    const result = price(recipe(SWORD, [[HILT, 3]]), [listed(ORE, [[10, 100]])], { settings: { recipes: [varies] } });
    expect(result.materials[0]).toMatchObject({ crafts: 3, cost: 30 });
  });

  it("never uses the same listing twice", () => {
    // The ore is needed as it is and for the bar: only one unit is cheap.
    const both = recipe(SWORD, [[ORE, 1], [BAR, 1]]);
    const result = price(both, [listed(ORE, [[1, 1], [50, 10]])]);
    expect(result.materials.map((m) => m.cost)).toEqual([1, 100]);
    expect(result.cost).toBe(101);
  });

  it("does not make materials with a cooldown, a specialization, or a recipe nobody can learn or that is ruled out", () => {
    const levels = [listed(ORE, [[1, 100]])];
    const bar = (settings: CraftSettings) => price(sword, levels, { settings }).materials[0]!.how;
    expect(bar({ recipes: [{ ...smelt, cooldown: 86_400 }] })).toBe("missing");
    expect(bar({ recipes: [{ ...smelt, spec: "Armorsmith" }] })).toBe("missing");
    expect(bar({ recipes: [{ ...smelt, learned: [] }] })).toBe("missing");
    expect(bar({ canMake: (r) => r.profession === "Blacksmithing" })).toBe("missing");
    expect(bar({ canMake: (r) => r.profession === "Mining" })).toBe("make");
  });

  it("stops at recipes that go round in a circle", () => {
    const circle = [recipe(ORE, [[GEM, 1]]), recipe(GEM, [[ORE, 1]])];
    const target = recipe(SWORD, [[ORE, 1]]);
    expect(price(target, [], { settings: { recipes: circle } }).materials[0]!.how).toBe("missing");
    expect(price(target, [listed(GEM, [[7, 1]])], { settings: { recipes: circle } })).toMatchObject({ cost: 7 });
  });
});

describe("a missing price", () => {
  it("is never free: the cost and the margin are unknown", () => {
    const result = price(sword, [listed(SWORD, [[1_000_000, 10]])]);
    expect(result.materials[0]).toMatchObject({ how: "missing", cost: null, listed: 0 });
    expect(result).toMatchObject({ cost: null, margin: null, marginPercent: null, noMargin: "missing_material" });
  });

  it("counts too few listed as missing, and says how many there are", () => {
    const result = price(sword, [listed(BAR, [[10, 3]]), listed(SWORD, [[1000, 10]])]);
    expect(result.materials[0]).toMatchObject({ how: "missing", listed: 3 });
    expect(result.margin).toBeNull();
  });

  it("does not take a random-suffix version for the plain item", () => {
    expect(price(sword, [listed(BAR, [[1, 100]], 1201)]).materials[0]!.how).toBe("missing");
    expect(price(sword, [listed(BAR, [[10, 5]]), listed(SWORD, [[1000, 10]], 1201)])).toMatchObject({ sale: null, noMargin: "not_listed" });
  });
});

describe("what it sells for", () => {
  const bars = listed(BAR, [[10, 50]]);

  it("is the lowest asking price after the auction house cut", () => {
    const result = price(sword, [bars, listed(SWORD, [[1000, 4], [1500, 6]])]);
    expect(result.sale).toEqual({ unitPrice: 1000, quantity: 10, auctions: 10, gross: 1000, cut: 50, net: 950 });
    expect(result.margin).toBe(950 - 150);
    expect(result.marginPercent).toBeCloseTo((800 / 150) * 100);
  });

  it("follows the cut setting and can be a loss", () => {
    const at = (cutPercent: number, unit: number) => price(sword, [bars, listed(SWORD, [[unit, 10]])], { settings: { cutPercent } }).margin;
    expect(at(15, 1000)).toBe(850 - 150);
    expect(at(0, 1000)).toBe(850);
    expect(at(5, 100)).toBe(95 - 150);
  });

  it("counts everything the craft makes", () => {
    const arrows = recipe(SWORD, [[BAR, 1]], { count: 200 });
    expect(price(arrows, [bars, listed(SWORD, [[2, 5000]])])).toMatchObject({ makes: 200, sale: { gross: 400, cut: 20, net: 380 }, margin: 370 });
    expect(price(arrows, [bars, listed(SWORD, [[2, 5000]])], { crafts: 3 })).toMatchObject({ makes: 600, cost: 30, margin: 1110 });
  });

  it("takes no margin from one absurd listing", () => {
    const result = price(sword, [bars, listed(SWORD, [[99_990_000, 1]])], { auctions: auctions([SWORD, 1]) });
    expect(result).toMatchObject({ sale: { unitPrice: 99_990_000, auctions: 1 }, margin: null, marginPercent: null, noMargin: "few_listed" });
  });

  it("nor from one auction with a stack in it", () => {
    const stack = [bars, listed(SWORD, [[99_990_000, 20]])];
    expect(price(sword, stack, { auctions: auctions([SWORD, 1]) }).margin).toBeNull();
    // Without auction counts, a price level counts as one auction.
    expect(createCalculator({ levels: stack }, { recipes: [], vendorGood: FLUX_VENDOR }).price(sword).noMargin).toBe("few_listed");
  });

  it("is not moved by an absurd listing above the others", () => {
    const result = price(sword, [bars, listed(SWORD, [[1000, 2], [99_990_000, 1]])], { auctions: auctions([SWORD, MIN_AUCTIONS]) });
    expect(result.sale!.unitPrice).toBe(1000);
    expect(result.margin).toBe(800);
  });

  it("says why there is none for an enchant and for nothing listed", () => {
    expect(price(recipe(null, [[BAR, 1]]), [bars])).toMatchObject({ cost: 10, sale: null, noMargin: "enchant" });
    expect(price(sword, [bars])).toMatchObject({ cost: 150, sale: null, margin: null, noMargin: "not_listed" });
  });
});

describe("gathered materials", () => {
  const mine = (...ids: number[]): CraftSettings => ({ gather: (id) => ids.includes(id) });
  const swords = listed(SWORD, [[1000, 10]]);

  it("cost no money, but count as what they would sell for after the cut", () => {
    const result = price(sword, [listed(BAR, [[10, 50]]), swords], { settings: mine(BAR) });
    expect(result.materials[0]).toEqual({ itemId: BAR, name: `Item ${BAR}`, quality: null, quantity: 5, how: "gather", cost: 0, worth: 47 });
    // Pays 1s for the flux. Five bars would bring 50 copper less the 5% cut, rounded up.
    expect(result).toMatchObject({ cost: 100, worth: 47, margin: 850, adds: 803 });
  });

  it("go into what is made from them", () => {
    const result = price(sword, [listed(ORE, [[2, 500]]), swords], { settings: mine(ORE) });
    expect(result.materials[0]).toMatchObject({ how: "make", cost: 0, worth: 19, materials: [{ how: "gather", quantity: 10, worth: 19 }] });
    expect(result).toMatchObject({ cost: 100, worth: 19, margin: 850, adds: 831 });
  });

  it("are sold rather than used up when buying gives up less", () => {
    // The ore for five bars would bring 950, the bars cost 50.
    const result = price(sword, [listed(ORE, [[100, 500]]), listed(BAR, [[10, 50]]), swords], { settings: mine(ORE) });
    expect(result.materials[0]).toMatchObject({ how: "buy", cost: 50 });
  });

  it("are worth what the whole amount costs, so one absurdly cheap listing does not make them worthless", () => {
    const worth = (levels: [number, number][], quantity = 5) => price(recipe(SWORD, [[BAR, quantity]]), [listed(BAR, levels), swords], { settings: mine(BAR) }).worth;
    expect(worth([[1, 1], [100, 50]])).toBe(401 - 21);
    // More than are listed: the rest at the dearest price.
    expect(worth([[10, 2], [100, 1]], 5)).toBe(320 - 16);
    // Nobody pays more than the vendor asks.
    expect(price(recipe(SWORD, [[FLUX, 3]]), [listed(FLUX, [[500, 50]]), swords], { settings: mine(FLUX) }).worth).toBe(300 - 15);
    // Needed twice: as it is and for the bar. The cheap listing counts once.
    expect(price(recipe(SWORD, [[ORE, 1], [BAR, 1]]), [listed(ORE, [[1, 1], [50, 10]]), swords], { settings: mine(ORE) }).worth).toBe(1 - 1 + 100 - 5);
  });

  it("nobody lists have an unknown worth, never zero, unless they cannot be sold", () => {
    expect(price(sword, [swords], { settings: mine(BAR) })).toMatchObject({ cost: 100, worth: null, margin: 850, adds: null });
    const bound = 12735; // Frayed Abomination Stitching
    expect(price(recipe(SWORD, [[bound, 1]]), [swords], { settings: mine(bound) })).toMatchObject({ cost: 0, worth: 0, adds: 950 });
  });

  it("are all there is when nothing may be bought from players", () => {
    const levels = [listed(BAR, [[10, 50]]), swords];
    expect(price(sword, levels, { settings: { auctionHouse: false } })).toMatchObject({ cost: null, adds: null, noMargin: "missing_material" });
    expect(price(sword, levels, { settings: { auctionHouse: false, ...mine(BAR) } })).toMatchObject({ cost: 100, adds: 803 });
  });

  it("change nothing when there are none", () => {
    expect(price(sword, [listed(BAR, [[10, 50]]), swords])).toMatchObject({ worth: 0, margin: 800, adds: 800 });
  });
});

describe("the usual price", () => {
  const levels = [listed(BAR, [[10, 50]]), listed(SWORD, [[9000, 10]])];
  const sale = (usual: number) => createCalculator({ levels, auctions: auctions([SWORD, 10]), usual: new Map([[SWORD, usual]]) }, { recipes: [], vendorGood: FLUX_VENDOR }).price(sword).sale;

  it("holds a sale down when the cheap ones just sold out, and says what is asked now", () => {
    expect(sale(1000)).toMatchObject({ unitPrice: 1000, askingNow: 9000, gross: 1000 });
  });

  it("never raises one", () => {
    expect(sale(20_000)).toMatchObject({ unitPrice: 9000, gross: 9000 });
    expect(sale(20_000)).not.toHaveProperty("askingNow");
  });
});

describe("sorting", () => {
  const craft = (name: string, margin: number | null, marginPercent: number | null, cost: number | null = 1): PricedCraft => ({
    recipe: recipe(SWORD, [[BAR, 1]], { name }),
    crafts: 1,
    makes: 1,
    materials: [],
    cost,
    worth: 0,
    sale: null,
    margin,
    adds: margin,
    marginPercent,
    noMargin: margin === null ? "not_listed" : null,
  });
  const crafts = [craft("D", null, null, null), craft("C", null, null), craft("B", 50, 10), craft("A", 20, 80), craft("E", -5, -1)];
  const names = (by: Parameters<typeof sortCrafts>[1]) => sortCrafts(crafts, by).map((c) => c.recipe.name).join("");

  it("puts crafts without a margin last", () => {
    expect(names("margin")).toBe("BAECD");
    expect(names("percent")).toBe("ABECD");
    expect(names("name")).toBe("ABCDE");
  });
});

describe("with the real recipes", () => {
  it("asks for the prices of what a material can be made from", () => {
    const belt = findRecipe(18402)!; // Runecloth Belt: bolts and thread
    const ids = pricedItems([belt]);
    // The belt, the bolt, the thread and the cloth the bolt is made from.
    for (const id of [belt.makes!, 14048, 14341, 14047]) expect(ids).toContain(id);
    expect(pricedItems([belt], { canMake: () => false }).sort()).toEqual([belt.makes!, 14048, 14341].sort());
  });

  it("prices a real chain: cloth to bolt to belt", () => {
    const belt = findRecipe(18402)!;
    const calculator = createCalculator({
      levels: [listed(14047, [[100, 1000]]), listed(14048, [[900, 50]]), listed(belt.makes!, [[20_000, 5]])],
      auctions: auctions([belt.makes!, 5]),
    });
    // 3 bolts of 5 cloth each at 1s, and 1 Rune Thread from a vendor at 50s.
    expect(calculator.price(belt)).toMatchObject({ cost: 1500 + 5000, margin: 19_000 - 6500 });
  });

  it("finishes for every recipe when everything is listed and when nothing is", () => {
    const ids = pricedItems(RECIPES);
    const all = createCalculator({ levels: ids.map((id) => listed(id, [[100, 10_000]])), auctions: new Map(ids.map((id) => [id, 9])) });
    for (const r of RECIPES) expect(all.price(r).cost, r.name).not.toBeNull();
    const none = createCalculator({ levels: [] });
    for (const r of RECIPES) expect(none.price(r).margin, r.name).toBeNull();
  });
});
