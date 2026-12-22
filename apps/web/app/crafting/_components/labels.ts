import type { GatherKind, LearnKind, NoMargin, RecipeRow } from "@wow/crafting";

export const LEARN_LABELS: Record<LearnKind, string> = {
  start: "Known from the start",
  trainer: "Trainer",
  vendor: "Vendor",
  favor: "Merchant's Favor",
  quest: "Quest",
  drop: "Drop",
  event: "Event",
  crafted: "Made by engineers",
};

export const learnedFrom = (r: RecipeRow): string => r.learned.map((k, i) => (i === 0 ? LEARN_LABELS[k] : LEARN_LABELS[k].toLowerCase().replace("merchant's favor", "Merchant's Favor"))).join(" or ");

/** What stands where the price would. */
export const NO_SALE: Record<Exclude<NoMargin, "missing_material" | "few_listed">, string> = {
  enchant: "Enchant",
  binds: "Can't be sold",
  not_listed: "None listed",
};

export function wait(seconds: number): string {
  return seconds < 5400 ? `${Math.round(seconds / 60)} min` : `${Math.round(seconds / 3600)} h`;
}

/** After "Needs the recipe:". */
export const LEARN_FROM: Record<LearnKind, string> = {
  start: "known from the start",
  trainer: "a trainer",
  vendor: "a vendor",
  favor: "Merchant's Favor",
  quest: "a quest",
  drop: "a drop",
  event: "an event",
  crafted: "made by engineers",
};

/** What each kind of gathering brings, for the tick boxes. */
export const GATHERS: Record<GatherKind, string> = {
  Herbalism: "Herbs",
  Mining: "Ore and stone",
  Skinning: "Skins",
  Fishing: "Fish",
  Enchanting: "Disenchanting",
  Loot: "Loot",
};

/** Where a gathered material comes from: "Herbalism 270", "loot", "disenchant green gear". */
export function gatheredFrom(ways: readonly { by: GatherKind; skill?: number }[]): string {
  return ways
    .map(({ by, skill }) => (by === "Loot" ? "loot" : by === "Enchanting" ? "disenchant green gear" : `${by}${skill ? ` ${skill}` : ""}`))
    .join(" or ");
}
