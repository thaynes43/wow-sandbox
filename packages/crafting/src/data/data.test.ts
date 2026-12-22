import { describe, expect, it } from "vitest";
import { readReference } from "@wow/db/reference";
import { REWARDS } from "@wow/favor/data";
import { canBeLearned, findItem, findRecipe, GATHER_KINDS, GATHERING, LEARN_KINDS, PROFESSIONS, RECIPE_SOURCES, RECIPES, SKILL_MAX, VENDOR_GOODS, waysToGather } from "./index.js";
import { TRAINER_SKILLS, UNSURE_SKILLS } from "./checked.js";

const label = (r: { name: string; id: number }) => `${r.name} (${r.id})`;

describe("recipes.json", () => {
  it("has each recipe once, in a known profession", () => {
    expect(new Set(RECIPES.map((r) => r.id)).size).toBe(RECIPES.length);
    expect(RECIPES.filter((r) => !PROFESSIONS.includes(r.profession))).toEqual([]);
    for (const p of PROFESSIONS) expect(RECIPES.filter((r) => r.profession === p && canBeLearned(r)).length, p).toBeGreaterThan(0);
  });

  it("says where every row comes from, for which build and when", () => {
    for (const r of RECIPES) {
      expect(r.sources[0], label(r)).toBe("game");
      for (const s of r.sources) expect(RECIPE_SOURCES[s], label(r)).toBeDefined();
      if (canBeLearned(r) && !r.learned.includes("start")) expect(r.sources, label(r)).toContain("att");
    }
    for (const s of Object.values(RECIPE_SOURCES)) {
      expect(s.build).toMatch(/^1\.\d+\.\d+\.\d+$/);
      expect(s.dated).toMatch(/^2026-|^20[3-9]\d-/);
      expect(s.url).toMatch(/^https:\/\//);
      expect(s.license).not.toBe("");
    }
  });

  it("calls every item what the rest of the site calls it", async () => {
    // Both files come from the same sources. When this fails, one import ran and the other did not.
    const { rows } = await readReference("auctions.game_items");
    const names = new Map(rows.map(([id, name, quality]) => [Number(id), { name, quality: Number(quality) }]));
    const used = new Set(RECIPES.flatMap((r) => [...(r.makes ? [r.makes] : []), ...r.materials.map(([id]) => id), ...r.taughtBy]));
    const own = [...used].map((id) => findItem(id)!);
    expect(own.filter((i) => names.get(i.id)?.name !== i.name || names.get(i.id)?.quality !== i.quality)).toEqual([]);
  });

  it("only names items it has a record of", () => {
    for (const r of RECIPES) {
      for (const id of [...(r.makes ? [r.makes] : []), ...r.materials.map(([m]) => m), ...r.taughtBy]) expect(findItem(id)?.name, `${label(r)}: item ${id}`).toBeTruthy();
      expect(r.name.trim(), String(r.id)).not.toBe("");
    }
  });

  it("has sane amounts", () => {
    for (const r of RECIPES) {
      expect(r.materials.length, label(r)).toBeGreaterThan(0);
      expect(new Set(r.materials.map(([id]) => id)).size, label(r)).toBe(r.materials.length);
      for (const [, quantity] of r.materials) {
        expect(Number.isInteger(quantity), label(r)).toBe(true);
        expect(quantity, label(r)).toBeGreaterThan(0);
        expect(quantity, label(r)).toBeLessThanOrEqual(120);
      }
      expect(r.count, label(r)).toBeGreaterThan(0);
      expect(r.count, label(r)).toBeLessThanOrEqual(200);
      if (r.range) expect(r.range[0] <= r.count && r.count <= r.range[1] && r.range[0] >= 1, label(r)).toBe(true);
    }
  });

  it("has a skill the game allows for every recipe someone can learn", () => {
    for (const r of RECIPES.filter(canBeLearned)) {
      expect(r.skill, label(r)).not.toBeNull();
      expect(r.skill!, label(r)).toBeGreaterThanOrEqual(1);
      expect(r.skill!, label(r)).toBeLessThanOrEqual(SKILL_MAX);
      expect(r.learned.every((k) => LEARN_KINDS.includes(k)), label(r)).toBe(true);
    }
  });

  it("has no recipe that needs what it makes", () => {
    for (const r of RECIPES) expect(r.materials.map(([id]) => id), label(r)).not.toContain(r.makes);
  });

  it("applies the corrections by hand", () => {
    for (const [id, skill] of Object.entries(TRAINER_SKILLS)) expect(findRecipe(Number(id)), id).toMatchObject({ skill, sources: expect.arrayContaining(["checked"]) as unknown });
    for (const id of UNSURE_SKILLS) expect(findRecipe(id), String(id)).toMatchObject({ skillUnsure: true });
  });

  it("agrees with the Merchant's Favor rewards", () => {
    const taught = new Map(RECIPES.flatMap((r) => r.taughtBy.map((id) => [id, r] as const)));
    for (const reward of REWARDS.filter((r) => r.kind === "recipe")) {
      const recipe = taught.get(reward.itemId);
      // One is only in guides from before launch, and the game's tables no longer have it.
      if (!recipe && reward.status === "unconfirmed") continue;
      expect(recipe, `${reward.name} (${reward.itemId})`).toBeDefined();
      expect(recipe!.learned, reward.name).toContain("favor");
      expect(recipe!.profession, reward.name).toBe(reward.profession);
      if (reward.skill !== null) expect(recipe!.skill, reward.name).toBe(reward.skill);
    }
  });

  // One recipe per profession and way to learn it, compared by hand with a
  // published Forever guide (wow-professions.com, 2026-12-22).
  it.each([
    ["Elixir of Minor Fortitude", 2334, "Alchemy", [["Earthroot", 2], ["Peacebloom", 1], ["Empty Vial", 1]], 1],
    ["Fire Oil", 7837, "Alchemy", [["Firefin Snapper", 2], ["Empty Vial", 1]], 2],
    ["Heavy Mithril Axe", 9993, "Blacksmithing", [["Mithril Bar", 12], ["Citrine", 2], ["Solid Grinding Stone", 1], ["Heavy Leather", 4]], 1],
    ["Nightfin Soup", 18243, "Cooking", [["Raw Nightfin Snapper", 1], ["Refreshing Spring Water", 1]], 1],
    ["Greater Magic Wand", 14807, "Enchanting", [["Simple Wood", 1], ["Lesser Magic Essence", 2]], 1],
    ["Hi-Explosive Bomb", 12619, "Engineering", [["Mithril Casing", 2], ["Unstable Trigger", 1], ["Solid Blasting Powder", 2]], null],
    ["Heavy Silk Bandage", 7929, "First Aid", [["Silk Cloth", 2]], 1],
    ["Barbaric Shoulders", 7151, "Leatherworking", [["Heavy Leather", 8], ["Cured Heavy Hide", 1], ["Fine Thread", 2]], 1],
    ["Smelt Bronze", 2659, "Mining", [["Copper Bar", 1], ["Tin Bar", 1]], 2],
    ["Runecloth Cuffs", null, "Tailoring", [["Bolt of Runecloth", 5], ["Ironweb Spider Silk", 1], ["Rune Thread", 1]], 1],
  ] as const)("%s has the materials the guide gives", (name, id, profession, materials, count) => {
    const recipe = id ? findRecipe(id)! : RECIPES.find((r) => r.name === name)!;
    expect(recipe).toMatchObject({ name, profession });
    expect(Object.fromEntries(recipe.materials.map(([item, n]) => [findItem(item)!.name, n]))).toEqual(Object.fromEntries(materials));
    if (count !== null) expect(recipe.count).toBe(count);
  });
});

describe("where materials come from", () => {
  const by = (name: string) => {
    const id = RECIPES.flatMap((r) => r.materials.map(([m]) => m)).find((m) => findItem(m)!.name === name)!;
    return waysToGather(id).map(({ id: _, ...way }) => way);
  };

  it("is one row per material and way, for materials only", () => {
    const materials = new Set(RECIPES.flatMap((r) => r.materials.map(([id]) => id)));
    expect(new Set(GATHERING.map((g) => `${g.id} ${g.by}`)).size).toBe(GATHERING.length);
    for (const g of GATHERING) {
      expect(materials, String(g.id)).toContain(g.id);
      expect(GATHER_KINDS).toContain(g.by);
      if (g.skill !== undefined) expect(g.skill, findItem(g.id)!.name).toBeGreaterThanOrEqual(1);
    }
    // Nodes state a skill, the others do not.
    expect(GATHERING.filter((g) => g.skill !== undefined && g.by !== "Herbalism" && g.by !== "Mining")).toEqual([]);
  });

  // Every skill WoW-Professions' Forever guides for Herbalism and Mining state (2026-12-22).
  it("asks for the skill the guides give", () => {
    const guide = {
      Herbalism: { Earthroot: 15, Stranglekelp: 85, Kingsblood: 125, Liferoot: 150, "Khadgar's Whisker": 185, "Ghost Mushroom": 245, "Golden Sansam": 260, "Mountain Silversage": 280, Plaguebloom: 285 },
      Mining: { "Tin Ore": 65, "Silver Ore": 75, "Iron Ore": 125, "Gold Ore": 155, "Mithril Ore": 175, "Truesilver Ore": 230, "Thorium Ore": 245, "Arcane Crystal": 275 },
    };
    for (const [skill, items] of Object.entries(guide)) for (const [name, needs] of Object.entries(items)) expect(by(name), name).toContainEqual(expect.objectContaining({ by: skill, skill: needs }));
  });

  it.each([
    ["Peacebloom", [{ by: "Herbalism", skill: 1 }]],
    ["Dreamfoil", [{ by: "Herbalism", skill: 270 }]],
    ["Black Lotus", [{ by: "Herbalism", skill: 250, rare: true }]],
    ["Copper Ore", [{ by: "Mining", skill: 1 }]],
    ["Thorium Ore", [{ by: "Mining", skill: 245 }]],
    ["Arcane Crystal", [{ by: "Mining", skill: 275, rare: true }]],
    ["Truesilver Ore", [{ by: "Mining", skill: 230, rare: true }]],
    ["Heavy Leather", [{ by: "Skinning" }]],
    ["Heavy Hide", [{ by: "Skinning", rare: true }]],
    ["Scale of Onyxia", [{ by: "Skinning", rare: true, where: "dungeon" }]],
    ["Stonescale Eel", [{ by: "Fishing" }]],
    ["Raw Winter Squid", [{ by: "Fishing", where: "season" }]],
    ["Illusion Dust", [{ by: "Enchanting" }]],
    ["Large Brilliant Shard", [{ by: "Enchanting", rare: true }]],
    ["Runecloth", [{ by: "Loot" }]],
    ["Righteous Orb", [{ by: "Loot", rare: true }]],
    ["Copper Bar", []],
    ["Bolt of Runecloth", []],
    ["Coarse Gorilla Hair", []],
  ] as const)("%s", (name, ways) => {
    expect(by(name)).toEqual(ways);
  });
});

describe("vendor goods", () => {
  it("are materials of some recipe, once each, with the item's name and a price", () => {
    const used = new Set(RECIPES.flatMap((r) => r.materials.map(([id]) => id)));
    expect(new Set(VENDOR_GOODS.map((v) => v.itemId)).size).toBe(VENDOR_GOODS.length);
    for (const v of VENDOR_GOODS) {
      expect(used, v.name).toContain(v.itemId);
      expect(findItem(v.itemId)?.name).toBe(v.name);
      expect(Number.isInteger(v.copper) && v.copper > 0, v.name).toBe(true);
    }
  });
});
