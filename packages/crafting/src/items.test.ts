import { describe, expect, it } from "vitest";
import { canBeLearned, findRecipe, RECIPES } from "./data/index.js";
import { CRAFTING_ITEM_IDS } from "./items.js";

describe("the items the feed looks up", () => {
  const ids = new Set(CRAFTING_ITEM_IDS);

  it("are all the page can show, each once", () => {
    expect(ids.size).toBe(CRAFTING_ITEM_IDS.length);
    const shown = RECIPES.filter(canBeLearned).flatMap((r) => [...(r.makes === null ? [] : [r.makes]), ...r.materials.map(([id]) => id), ...r.taughtBy]);
    expect(shown.filter((id) => !ids.has(id))).toEqual([]);
  });

  it("start with what is made, so crafts have details first", () => {
    const made = new Set(RECIPES.filter((r) => canBeLearned(r) && r.makes !== null).map((r) => r.makes!));
    expect(CRAFTING_ITEM_IDS.slice(0, made.size).every((id) => made.has(id))).toBe(true);
  });

  it("leave out what only recipes nobody can learn yet need", () => {
    const hammer = findRecipe(21161)!; // Sulfuron Hammer
    expect(canBeLearned(hammer)).toBe(false);
    expect(ids).not.toContain(hammer.makes);
  });
});
