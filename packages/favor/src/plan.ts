import { PRICE_LEVEL_LIMITS, type ItemPriceLevels } from "@wow/auctions";
import {
  CAMPS,
  CRATES,
  FIRST_CRATES,
  LIMITS,
  MATERIALS,
  PLAN_LIMITS,
  REWARDS,
  type Crate,
  type Faction,
  type Npc,
  type Reward,
} from "./data/index.js";
import { optimize, type Solution, type Supply } from "./planner/optimize.js";

// Turns "I want these rewards" into a shopping list. Pure: prices come in as
// price levels, so tests and pages use the same code.

/**
 * The simple-plan rule, one number: of all plans that cost at most this much
 * more than the cheapest, take the one with the fewest kinds of crate and
 * different things to buy (ADR-004).
 */
export const SIMPLE_EXTRA_PERCENT = 10;
export const SIMPLE_RULE = `Fewest kinds of crate and things to buy, for at most ${SIMPLE_EXTRA_PERCENT}% more than the cheapest plan.`;

/** Show the cheapest plan beside the simple one when it saves at least this much: 1 gold. */
export const WORTH_SHOWING_COPPER = 10_000;

export interface PlanRequest {
  faction: Faction;
  rewards: { itemId: number; quantity: number }[];
  /** A favor amount to reach; used only when no reward is chosen. */
  favor?: number | null;
  /** Favor the character has already. */
  held?: number;
  /** The character has never handed in a crate, so the one-time quests still pay. */
  firstCrates?: boolean;
  /** Character level; crates above it cannot be opened. */
  level?: number;
  /** Empty crates and materials the player has already. */
  owned?: { itemId: number; quantity: number }[];
}

export interface PlanItem {
  itemId: number;
  name: string;
  quality: number;
}

export interface ChosenReward {
  reward: Reward;
  name: string;
  itemId: number;
  quantity: number;
  favor: number;
  vendor: Npc;
  /** For the few rewards players can sell: what buying it outright asks, null when none is listed. */
  onAuctionHouse?: { cost: number; asOf: Date } | null;
}

export interface PlanCrate extends PlanItem {
  count: number;
  favorEach: number;
  favorConfirmed: boolean;
  minLevel: number;
  fills: (PlanItem & { crates: number; perCrate: number; quantity: number })[];
}

export interface PlanPurchase extends PlanItem {
  role: "crate" | "material";
  needed: number;
  owned: number;
  bought: number;
  cost: number;
  unitFrom: number | null;
  unitTo: number | null;
  /** When these prices were read; null when nothing is bought. */
  asOf: Date | null;
}

/** Filled crates of one rank and colour are the same item, whatever is inside. */
export interface PlanHandIn {
  itemId: number;
  name: string;
  quality: number;
  count: number;
  favor: number;
  favorConfirmed: boolean;
}

export interface PlanView {
  crates: PlanCrate[];
  handIn: PlanHandIn[];
  crateCount: number;
  purchases: PlanPurchase[];
  /** Asking prices in copper for everything still to buy. */
  cost: number;
  favorFromCrates: number;
  favorFromFirstCrates: number;
  /** Favor left after buying what was asked for; negative when the plan falls short. */
  favorLeft: number;
  /** Days it takes under a daily hand-in limit; null while none is known. */
  days: number | null;
  /** The oldest price the plan relies on. */
  oldestPrice: Date | null;
}

export type PlanStatus =
  /** No reward and no favor amount. */
  | "nothing_chosen"
  /** More left to earn than PLAN_LIMITS.favor. */
  | "too_much"
  /** The favor already held is enough. */
  | "covered"
  /** No crate has a price, so there is nothing to plan with. */
  | "no_prices"
  /** The listings we have do not cover the whole amount; `moreMayBeListed` says why. */
  | "short"
  | "ready";

export interface FavorPlan {
  status: PlanStatus;
  rewards: ChosenReward[];
  favorNeeded: number;
  favorHeld: number;
  /** Still to earn, after what is held. */
  favorToEarn: number;
  /** How much of that the listings can cover; below favorToEarn when status is "short". */
  favorReachable: number;
  /**
   * With status "short": the plan ran out of prices we read, not of listings.
   * Only the cheapest price levels of an item are read, so for an item at that
   * cap more may be for sale, and "not enough is listed" would be a guess.
   */
  moreMayBeListed: boolean;
  /** The recommended plan. */
  plan: PlanView | null;
  /** The cheapest plan, when it saves enough to be worth more trips. */
  cheapest: PlanView | null;
  /** What the recommended plan costs beyond the cheapest, in copper. */
  extraCost: number;
  /** Crates this character could use that nobody is selling, or that cannot be filled. */
  notListed: PlanItem[];
  /** Which sources the prices came from. */
  priceSources: ItemPriceLevels["source"][];
}

const ITEMS = new Map<number, PlanItem>(
  [...CRATES, ...MATERIALS].map(({ itemId, name, quality }) => [itemId, { itemId, name, quality }]),
);
const REWARD_BY_ID = new Map(REWARDS.flatMap((r) => [[r.itemId, r] as const, ...(r.hordeItemId ? [[r.hordeItemId, r] as const] : [])]));

export function findReward(itemId: number): Reward | undefined {
  return REWARD_BY_ID.get(itemId);
}

/** An empty crate or a crate material, the things a player can say they own. */
export function findSupplyItem(itemId: number): PlanItem | undefined {
  return ITEMS.get(itemId);
}

export function rewardFor(reward: Reward, faction: Faction): { itemId: number; name: string; vendor: Npc } {
  const camp = CAMPS[faction];
  const horde = faction === "horde";
  return {
    itemId: (horde && reward.hordeItemId) || reward.itemId,
    name: (horde && reward.hordeName) || reward.name,
    vendor: reward.profession
      ? camp.recipes[reward.profession]
      : reward.kind === "mount"
        ? camp.mount
        : reward.kind === "tool"
          ? camp.tools
          : camp.goods,
  };
}

/** Every item a plan may need a price for. */
export function pricedItemIds(request: Pick<PlanRequest, "rewards">): number[] {
  const sellable = request.rewards.map((r) => findReward(r.itemId)).filter((r) => r?.sellable);
  return [...ITEMS.keys(), ...new Set(sellable.map((r) => r!.itemId))];
}

/** The one-time favor from a character's first crates, once `crates` are handed in. */
function firstCratesFavor(crates: number): number {
  return FIRST_CRATES.filter((b) => crates >= b.crates).reduce((sum, b) => sum + b.favor, 0);
}

/**
 * Favor the crates themselves must bring in. A one-time bonus counts only when
 * the amount left is so large that every plan hands in enough crates for it.
 */
function favorFromCratesNeeded(toEarn: number, firstCrates: boolean, crates: readonly Crate[]): number {
  if (!firstCrates) return toEarn;
  const most = Math.max(...crates.map((c) => c.favor), 0);
  let needed = toEarn;
  for (const bonus of FIRST_CRATES) {
    const rest = toEarn - firstCratesFavor(bonus.crates);
    if (bonus.crates === 1 || rest > (bonus.crates - 1) * most) needed = Math.max(1, rest);
  }
  return needed;
}

export function planFavor(request: PlanRequest, prices: readonly ItemPriceLevels[]): FavorPlan {
  const { faction, firstCrates = false, level = PLAN_LIMITS.levelMax } = request;
  // Crates and materials have no variants, so only plain listings count.
  const priced = new Map(prices.filter((p) => p.suffixId === 0 && p.levels.length > 0).map((p) => [p.itemId, p]));

  const rewards = request.rewards.flatMap(({ itemId, quantity }): ChosenReward[] => {
    const reward = findReward(itemId);
    if (!reward || quantity < 1) return [];
    const chosen: ChosenReward = { reward, ...rewardFor(reward, faction), quantity, favor: reward.favor * quantity };
    if (reward.sellable) {
      const listing = priced.get(reward.itemId);
      const cost = listing ? costOf(listing, quantity) : null;
      chosen.onAuctionHouse = listing && cost !== null ? { cost, asOf: listing.asOf } : null;
    }
    return [chosen];
  });
  const favorNeeded = rewards.length > 0 ? rewards.reduce((sum, r) => sum + r.favor, 0) : Math.max(0, request.favor ?? 0);
  const favorHeld = Math.max(0, request.held ?? 0);
  const favorToEarn = Math.max(0, favorNeeded - favorHeld);

  const crates = CRATES.filter((c) => c.minLevel <= level);
  const owned = new Map((request.owned ?? []).map((o) => [o.itemId, o.quantity]));
  const supplies = new Map<number, Supply>();
  for (const itemId of ITEMS.keys()) {
    supplies.set(itemId, { owned: owned.get(itemId) ?? 0, levels: priced.get(itemId)?.levels ?? [] });
  }
  const available = (itemId: number, quantity = 1) => {
    const s = supplies.get(itemId)!;
    return s.owned + s.levels.reduce((sum, l) => sum + l.quantity, 0) >= quantity;
  };

  const result: FavorPlan = {
    status: "ready",
    rewards,
    favorNeeded,
    favorHeld,
    favorToEarn,
    favorReachable: favorToEarn,
    moreMayBeListed: false,
    plan: null,
    cheapest: null,
    extraCost: 0,
    notListed: crates
      .filter((c) => !available(c.itemId) || !c.fills.some((f) => available(f.itemId, f.quantity)))
      .map((c) => ITEMS.get(c.itemId)!),
    priceSources: [...new Set([...priced.values()].filter((p) => ITEMS.has(p.itemId)).map((p) => p.source))].sort(),
  };
  if (favorNeeded === 0) return { ...result, status: "nothing_chosen" };
  if (favorToEarn === 0) return { ...result, status: "covered" };
  // The search grows with what is left to earn, whatever the rewards cost.
  if (favorToEarn > PLAN_LIMITS.favor) return { ...result, status: "too_much" };

  const target = favorFromCratesNeeded(favorToEarn, firstCrates, crates);
  const outcome = optimize({
    kinds: crates.map((c) => ({ item: c.itemId, favor: c.favor, fills: c.fills.map((f) => ({ item: f.itemId, quantity: f.quantity })) })),
    supplies,
    target,
    extraPercent: SIMPLE_EXTRA_PERCENT,
  });
  const moreMayBeListed = outcome.reachable < target && couldReach(target, crates, supplies, (itemId) => atLevelCap(priced.get(itemId)));
  if (!outcome.cheapest || !outcome.simplest) {
    const cratesPriced = crates.some((c) => priced.has(c.itemId));
    return { ...result, status: cratesPriced ? "short" : "no_prices", favorReachable: 0, moreMayBeListed };
  }

  const view = (solution: Solution): PlanView => {
    const byKind = new Map<number, PlanCrate>();
    const sealed = new Map<number, PlanHandIn>();
    for (const use of solution.uses) {
      const crate = crates[use.kind]!;
      const fill = crate.fills[use.fill]!;
      const entry = byKind.get(use.kind) ?? {
        ...ITEMS.get(crate.itemId)!,
        count: 0,
        favorEach: crate.favor,
        favorConfirmed: crate.favorStatus === "confirmed",
        minLevel: crate.minLevel,
        fills: [],
      };
      entry.count += use.crates;
      entry.fills.push({ ...ITEMS.get(fill.itemId)!, crates: use.crates, perCrate: fill.quantity, quantity: fill.quantity * use.crates });
      byKind.set(use.kind, entry);

      const handIn = sealed.get(crate.sealedItemId) ?? {
        itemId: crate.sealedItemId,
        name: `Sealed ${crate.rank} Crate`,
        quality: crate.quality,
        count: 0,
        favor: 0,
        favorConfirmed: crate.favorStatus === "confirmed",
      };
      handIn.count += use.crates;
      handIn.favor += use.crates * crate.favor;
      sealed.set(crate.sealedItemId, handIn);
    }
    const crateCount = solution.uses.reduce((sum, u) => sum + u.crates, 0);
    const crateIds = new Set(crates.map((c) => c.itemId));
    const purchases = solution.purchases.map(({ item, ...rest }): PlanPurchase => ({
      ...ITEMS.get(item)!,
      role: crateIds.has(item) ? "crate" : "material",
      ...rest,
      asOf: rest.bought > 0 ? priced.get(item)!.asOf : null,
    }));
    const times = purchases.flatMap((p) => (p.asOf ? [p.asOf.getTime()] : []));
    const favorFromFirstCrates = firstCrates ? firstCratesFavor(crateCount) : 0;
    return {
      crates: [...byKind.values()],
      handIn: [...sealed.values()],
      crateCount,
      purchases,
      cost: solution.cost,
      favorFromCrates: solution.favor,
      favorFromFirstCrates,
      favorLeft: favorHeld + solution.favor + favorFromFirstCrates - favorNeeded,
      days: LIMITS.cratesPerDay ? Math.ceil(crateCount / LIMITS.cratesPerDay) : null,
      oldestPrice: times.length > 0 ? new Date(Math.min(...times)) : null,
    };
  };

  const plan = view(outcome.simplest);
  // Quest favor the target left out can still cover it, so the balance decides.
  const short = plan.favorLeft < 0;
  const extraCost = outcome.simplest.cost - outcome.cheapest.cost;
  return {
    ...result,
    status: short ? "short" : "ready",
    favorReachable: Math.min(favorToEarn, plan.favorFromCrates + plan.favorFromFirstCrates),
    moreMayBeListed: short && moreMayBeListed,
    plan,
    cheapest: extraCost >= WORTH_SHOWING_COPPER ? view(outcome.cheapest) : null,
    extraCost,
  };
}

/** True when an item has as many price levels as are ever read, so dearer ones may be missing. */
function atLevelCap(listing: ItemPriceLevels | undefined): boolean {
  return (listing?.levels.length ?? 0) >= PRICE_LEVEL_LIMITS.levelsPerVariant;
}

/** Whether the target would be in reach if every item at the level cap had no end. */
function couldReach(
  target: number,
  crates: readonly Crate[],
  supplies: ReadonlyMap<number, Supply>,
  endless: (itemId: number) => boolean,
): boolean {
  const units = (itemId: number) => {
    const s = supplies.get(itemId)!;
    return endless(itemId) ? Infinity : s.owned + s.levels.reduce((sum, l) => sum + l.quantity, 0);
  };
  const most = crates.reduce((sum, c) => {
    const fillable = c.fills.reduce((n, f) => n + Math.floor(units(f.itemId) / f.quantity), 0);
    return sum + c.favor * Math.min(units(c.itemId), fillable);
  }, 0);
  return most >= target;
}

function costOf(listing: ItemPriceLevels, quantity: number): number | null {
  let left = quantity;
  let cost = 0;
  for (const level of listing.levels) {
    const take = Math.min(left, level.quantity);
    cost += take * level.unitPrice;
    left -= take;
    if (left === 0) return cost;
  }
  return null;
}
