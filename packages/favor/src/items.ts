import { getItemDetails, itemLine, type ItemDetails } from "@wow/auctions";
import type { Database } from "@wow/db";
import { CRATES, MATERIALS, REWARDS } from "./data/index.js";

// What the rewards, crates and materials do, from Blizzard's item records. The
// auction feed looks these items up first, whether or not anyone lists them.

const REWARD_IDS = REWARDS.flatMap((r) => (r.hordeItemId ? [r.itemId, r.hordeItemId] : [r.itemId]));

/** Every item this section shows, the rewards first. */
export const FAVOR_ITEM_IDS: readonly number[] = [
  ...REWARD_IDS,
  ...CRATES.map((c) => c.itemId),
  ...new Set(CRATES.map((c) => c.sealedItemId)),
  ...MATERIALS.map((m) => m.itemId),
];

/** The rewards' details by item id; null for one Blizzard has no record of. */
export function getRewardDetails(db: Database): Promise<Map<number, ItemDetails | null>> {
  return getItemDetails(db, REWARD_IDS);
}

/**
 * One line per reward on what it does, by item id. For a recipe, what the item
 * it makes does. Null when Blizzard has no record; absent when there is
 * nothing to say or nobody has looked yet.
 */
export function rewardLines(details: ReadonlyMap<number, ItemDetails | null>): Record<number, string | null> {
  const lines: Record<number, string | null> = {};
  for (const [id, d] of details) {
    const line = d && itemLine(d);
    if (line || d === null) lines[id] = line;
  }
  return lines;
}
