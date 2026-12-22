import { canBeLearned, RECIPES } from "./data/index.js";

const SHOWN = RECIPES.filter(canBeLearned);

/**
 * Every item this section shows, so the auction feed looks up what each one
 * does whether or not anyone lists it (ADR-005): first what the recipes make,
 * then their materials, then the items that teach them.
 */
export const CRAFTING_ITEM_IDS: readonly number[] = [
  ...new Set([
    ...SHOWN.flatMap((r) => (r.makes === null ? [] : [r.makes])),
    ...SHOWN.flatMap((r) => r.materials.map(([id]) => id)),
    ...SHOWN.flatMap((r) => r.taughtBy),
  ]),
];
