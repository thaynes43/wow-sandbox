import { AUCTION_CUT_PERCENT, type ItemPriceLevels, type PriceLevel } from "@wow/auctions";
import { canBeLearned, findItem, findVendorGood, RECIPES, type RecipeRow, type VendorGood } from "./data/index.js";

// What a craft costs and brings in. Pure: recipes and prices come in, so tests,
// pages, tools and a later planner use the same code (ADR-007).

/**
 * An item with fewer auctions than this has no price to rely on: a single
 * absurd listing would be the whole market. Its asking price is shown, but no
 * margin is worked out from it.
 */
export const MIN_AUCTIONS = 3;

export interface CraftPrices {
  /** From getLatestPriceLevels. Only plain items count; random-suffix versions are other goods. */
  levels: ItemPriceLevels[];
  /** Auctions per item id. Without an entry, each price level counts as one. */
  auctions?: ReadonlyMap<number, number>;
}

export interface CraftSettings {
  /** What the auction house keeps of a sale, in percent. */
  cutPercent?: number;
  /** Whether a material may be made with this recipe. Default: any recipe someone can learn. */
  canMake?: (recipe: RecipeRow) => boolean;
  /** Replace the real recipes and vendor goods, for tests. */
  recipes?: readonly RecipeRow[];
  vendorGood?: (itemId: number) => VendorGood | undefined;
}

interface MaterialBase {
  itemId: number;
  name: string;
  quality: number | null;
  /** How many this craft needs. */
  quantity: number;
}

/** Bought: from the auction house, a vendor, or the cheapest first from one and the rest from the other. */
export interface BoughtMaterial extends MaterialBase {
  how: "buy";
  cost: number;
  fromAuctions: number;
  auctionCost: number;
  fromVendor: number;
  vendorCost: number;
  /** The vendor, when only one sells it. */
  vendorWhere?: string;
}

/** Made from its own materials, because that is cheaper or the only way. */
export interface MadeMaterial extends MaterialBase {
  how: "make";
  cost: number;
  recipe: RecipeRow;
  crafts: number;
  /** Made beyond what is needed. They are paid for in full. */
  leftOver: number;
  materials: Material[];
}

export interface MissingMaterial extends MaterialBase {
  how: "missing";
  cost: null;
  /** How many of them are listed: too few. */
  listed: number;
  /** It cannot be traded, so nobody will ever list it. */
  binds: boolean;
}

export type Material = BoughtMaterial | MadeMaterial | MissingMaterial;

export interface Sale {
  /** The lowest asking price for one. */
  unitPrice: number;
  /** Units and auctions listed now. */
  quantity: number;
  auctions: number;
  /** For everything the craft makes: the asking price, the cut and what is left. */
  gross: number;
  cut: number;
  net: number;
}

/** Why there is no margin. */
export type NoMargin = "enchant" | "binds" | "not_listed" | "few_listed" | "missing_material";

export interface PricedCraft {
  recipe: RecipeRow;
  /** How many times it is made, and how many items that gives (the average, when it varies). */
  crafts: number;
  makes: number;
  materials: Material[];
  /** Null when a material has no price. Never zero for a missing one. */
  cost: number | null;
  sale: Sale | null;
  margin: number | null;
  /** Margin per 100 copper of cost. */
  marginPercent: number | null;
  noMargin: NoMargin | null;
}

/** Units already spoken for by this craft, so no listing is used twice. */
type Taken = Map<number, number>;

export interface Calculator {
  price(recipe: RecipeRow, crafts?: number): PricedCraft;
}

export function createCalculator(prices: CraftPrices, settings: CraftSettings = {}): Calculator {
  const { cutPercent = AUCTION_CUT_PERCENT, canMake = () => true, recipes = RECIPES, vendorGood = findVendorGood } = settings;
  const levels = new Map(prices.levels.filter((l) => l.suffixId === 0).map((l) => [l.itemId, l.levels]));

  // A recipe with a cooldown makes one a day or less, so it does not supply a
  // material; a specialization's recipe is one most people cannot learn.
  const makers = new Map<number, RecipeRow[]>();
  for (const r of recipes) {
    if (r.makes === null || r.cooldown || r.spec || !canBeLearned(r) || !canMake(r)) continue;
    makers.set(r.makes, [...(makers.get(r.makes) ?? []), r]);
  }

  const base = (itemId: number, quantity: number): MaterialBase => {
    const item = findItem(itemId);
    return { itemId, name: item?.name ?? `Item ${itemId}`, quality: item?.quality ?? null, quantity };
  };

  function buy(itemId: number, quantity: number, taken: Taken): BoughtMaterial | MissingMaterial {
    const vendor = vendorGood(itemId);
    const { units, cost, listed } = walk(levels.get(itemId) ?? [], taken.get(itemId) ?? 0, quantity, vendor?.copper ?? Infinity);
    if (units < quantity && !vendor) return { ...base(itemId, quantity), how: "missing", cost: null, listed, binds: findItem(itemId)?.binds === true };
    taken.set(itemId, (taken.get(itemId) ?? 0) + units);
    const fromVendor = quantity - units;
    const vendorCost = fromVendor * (vendor?.copper ?? 0);
    return {
      ...base(itemId, quantity),
      how: "buy",
      cost: cost + vendorCost,
      fromAuctions: units,
      auctionCost: cost,
      fromVendor,
      vendorCost,
      ...(fromVendor > 0 && vendor?.where ? { vendorWhere: vendor.where } : {}),
    };
  }

  /** The cheapest way to make a material, or null. `making` keeps a circle of recipes from feeding itself. */
  function make(itemId: number, quantity: number, taken: Taken, making: ReadonlySet<number>): { made: MadeMaterial; taken: Taken } | null {
    let best: { made: MadeMaterial; taken: Taken } | null = null;
    for (const recipe of makers.get(itemId) ?? []) {
      if (recipe.materials.some(([id]) => making.has(id))) continue;
      // Count on the fewest a craft can give.
      const each = recipe.range?.[0] ?? recipe.count;
      const crafts = Math.ceil(quantity / each);
      const used = new Map(taken);
      const materials = obtainAll(recipe, crafts, used, new Set([...making, itemId]));
      const cost = total(materials);
      if (cost === null || (best && best.made.cost <= cost)) continue;
      best = { made: { ...base(itemId, quantity), how: "make", cost, recipe, crafts, leftOver: crafts * each - quantity, materials }, taken: used };
    }
    return best;
  }

  function obtain(itemId: number, quantity: number, taken: Taken, making: ReadonlySet<number>): Material {
    const ifBought = new Map(taken);
    const bought = buy(itemId, quantity, ifBought);
    const own = make(itemId, quantity, taken, making);
    const useOwn = own && (bought.cost === null || own.made.cost < bought.cost);
    for (const [id, units] of useOwn ? own.taken : ifBought) taken.set(id, units);
    return useOwn ? own.made : bought;
  }

  const obtainAll = (recipe: RecipeRow, crafts: number, taken: Taken, making: ReadonlySet<number>) =>
    recipe.materials.map(([id, quantity]) => obtain(id, quantity * crafts, taken, making));

  function sell(recipe: RecipeRow, makes: number): { sale: Sale | null; reason: NoMargin | null } {
    if (recipe.makes === null) return { sale: null, reason: "enchant" };
    const listed = levels.get(recipe.makes) ?? [];
    if (listed.length === 0) return { sale: null, reason: findItem(recipe.makes)?.binds ? "binds" : "not_listed" };
    const auctions = prices.auctions?.get(recipe.makes) ?? listed.length;
    const unitPrice = Math.min(...listed.map((l) => l.unitPrice));
    const gross = Math.round(unitPrice * makes);
    const cut = Math.ceil((gross * cutPercent) / 100);
    const sale = { unitPrice, quantity: listed.reduce((sum, l) => sum + l.quantity, 0), auctions, gross, cut, net: gross - cut };
    return { sale, reason: auctions < MIN_AUCTIONS ? "few_listed" : null };
  }

  return {
    price(recipe, crafts = 1) {
      const materials = obtainAll(recipe, crafts, new Map(), new Set(recipe.makes === null ? [] : [recipe.makes]));
      const cost = total(materials);
      const makes = recipe.count * crafts;
      const { sale, reason } = sell(recipe, makes);
      const noMargin = reason ?? (cost === null ? "missing_material" : null);
      const margin = sale && cost !== null && noMargin === null ? sale.net - cost : null;
      return { recipe, crafts, makes, materials, cost, sale, margin, marginPercent: margin !== null && cost ? (margin / cost) * 100 : null, noMargin };
    },
  };
}

/** Takes units from the cheapest up, skipping `from`, stopping at a price a vendor beats. */
function walk(levels: PriceLevel[], from: number, wanted: number, limit: number): { units: number; cost: number; listed: number } {
  let skip = from;
  let units = 0;
  let cost = 0;
  let listed = 0;
  for (const level of [...levels].sort((a, b) => a.unitPrice - b.unitPrice)) {
    const free = Math.max(0, level.quantity - skip);
    skip = Math.max(0, skip - level.quantity);
    listed += free;
    if (level.unitPrice >= limit) continue;
    const take = Math.min(free, wanted - units);
    units += take;
    cost += take * level.unitPrice;
  }
  return { units, cost, listed };
}

const total = (materials: Material[]): number | null =>
  materials.reduce<number | null>((sum, m) => (sum === null || m.cost === null ? null : sum + m.cost), 0);

/** Every item whose price a calculation for these recipes can need. */
export function pricedItems(recipes: readonly RecipeRow[], settings: Pick<CraftSettings, "canMake"> = {}): number[] {
  const ids = new Set<number>();
  const queue: number[] = [];
  const add = (id: number) => {
    if (!ids.has(id)) {
      ids.add(id);
      queue.push(id);
    }
  };
  const makers = new Map<number, RecipeRow[]>();
  for (const r of RECIPES) if (r.makes !== null && (settings.canMake?.(r) ?? true)) makers.set(r.makes, [...(makers.get(r.makes) ?? []), r]);
  for (const r of recipes) {
    if (r.makes !== null) ids.add(r.makes);
    for (const [id] of r.materials) add(id);
  }
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    for (const r of makers.get(id) ?? []) for (const [material] of r.materials) add(material);
  }
  return [...ids];
}

export type SortKey = "margin" | "percent" | "name";

/** Crafts without a margin go last, those with a known cost first among them. */
export function sortCrafts(crafts: PricedCraft[], by: SortKey): PricedCraft[] {
  const value = (c: PricedCraft) => (by === "percent" ? c.marginPercent : c.margin);
  const byName = (a: PricedCraft, b: PricedCraft) => a.recipe.name.localeCompare(b.recipe.name) || a.recipe.id - b.recipe.id;
  if (by === "name") return [...crafts].sort(byName);
  return [...crafts].sort((a, b) => {
    const [x, y] = [value(a), value(b)];
    if (x === null || y === null) return Number(x === null) - Number(y === null) || Number(a.cost === null) - Number(b.cost === null) || byName(a, b);
    return y - x || byName(a, b);
  });
}
