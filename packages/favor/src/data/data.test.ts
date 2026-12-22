import { describe, expect, it } from "vitest";
import { readReference } from "@wow/db/reference";
import { CAMPS, CRATES, LIMITS, MATERIALS, PROFESSIONS, REWARDS, SOURCES, type SourceId, type Status } from "./index.js";

// Consistency of the facts file. These rules describe the game as our sources
// do; if a correction breaks one, either the correction or the rule is wrong.

const everyFact: { name: string; status: Status; sources: SourceId[]; checked: string }[] = [
  ...CRATES.map((c) => ({ name: `${c.name} favor`, status: c.favorStatus, sources: c.favorSources, checked: c.checked })),
  ...CRATES.map((c) => ({ name: `${c.name} contents`, status: c.contentsStatus, sources: c.contentsSources, checked: c.checked })),
  ...REWARDS.map((r) => ({ name: r.name, status: r.status, sources: r.sources, checked: r.checked })),
];
const wholeAbove = (value: number, least: number) => Number.isSafeInteger(value) && value >= least;

describe("item names", () => {
  it("are the ones the rest of the site uses", async () => {
    const { rows } = await readReference("auctions.game_items");
    const names = new Map(rows.map(([id, name, quality]) => [Number(id), { name, quality: Number(quality) }]));
    const own = [
      ...CRATES,
      ...MATERIALS,
      ...REWARDS,
      ...REWARDS.flatMap((r) => (r.hordeItemId && r.hordeName ? [{ itemId: r.hordeItemId, name: r.hordeName, quality: r.quality }] : [])),
    ];
    expect(own.filter((i) => names.get(i.itemId)?.name !== i.name || names.get(i.itemId)?.quality !== i.quality).map((i) => `${i.itemId} ${i.name}`)).toEqual([]);
  });
});

describe("every fact", () => {
  it("names its sources and the day it was checked", () => {
    for (const fact of everyFact) {
      expect(fact.sources.length, fact.name).toBeGreaterThan(0);
      expect(new Set(fact.sources).size, fact.name).toBe(fact.sources.length);
      for (const id of fact.sources) expect(SOURCES[id]?.url, `${fact.name}: ${id}`).toMatch(/^https:\/\//);
      expect(fact.checked, fact.name).toMatch(/^20\d\d-\d\d-\d\d$/);
      expect(Date.parse(fact.checked), fact.name).toBeLessThanOrEqual(Date.now() + 86_400_000);
    }
  });

  it("has two different sites behind it when it is called confirmed", () => {
    for (const fact of everyFact.filter((f) => f.status === "confirmed")) {
      expect(new Set(fact.sources.map((id) => SOURCES[id].name)).size, fact.name).toBeGreaterThanOrEqual(2);
    }
  });
});

describe("crates", () => {
  const ranks = { Apprentice: [10, 5], Journeyman: [10, 10], Expert: [20, 15], Artisan: [35, 20] } as const;

  it("are 30 different items in four ranks, two kinds of herbs in the upper two", () => {
    expect(CRATES).toHaveLength(30);
    expect(new Set(CRATES.map((c) => c.itemId)).size).toBe(30);
    expect(new Set(CRATES.map((c) => c.name)).size).toBe(30);
    for (const rank of Object.keys(ranks)) {
      expect(CRATES.filter((c) => c.rank === rank)).toHaveLength(rank === "Expert" || rank === "Artisan" ? 8 : 7);
    }
  });

  it("give favor by rank, twice as much for the green ones", () => {
    for (const crate of CRATES) {
      const [level, favor] = ranks[crate.rank];
      const green = ["Fabrics", "Ingots", "Parts"].includes(crate.kind);
      expect(crate.minLevel, crate.name).toBe(level);
      expect(crate.quality, crate.name).toBe(green ? 2 : 1);
      expect(crate.favor, crate.name).toBe(green ? favor * 2 : favor);
      expect(crate.name).toContain(crate.rank);
      expect(crate.name).toContain(crate.kind);
    }
  });

  it("take two to five different known materials", () => {
    const materials = new Set(MATERIALS.map((m) => m.itemId));
    for (const crate of CRATES) {
      expect(crate.fills.length, crate.name).toBeGreaterThanOrEqual(2);
      expect(crate.fills.length, crate.name).toBeLessThanOrEqual(5);
      for (const fill of crate.fills) {
        expect(materials.has(fill.itemId), `${crate.name}: ${fill.itemId}`).toBe(true);
        expect(wholeAbove(fill.quantity, 1), crate.name).toBe(true);
        expect(fill.quantity, crate.name).toBeLessThanOrEqual(45);
      }
    }
    expect(new Set(MATERIALS.map((m) => m.itemId)).size).toBe(MATERIALS.length);
    const used = new Set(CRATES.flatMap((c) => c.fills.map((f) => f.itemId)));
    expect(MATERIALS.filter((m) => !used.has(m.itemId))).toEqual([]);
  });

  it("share no material", () => {
    // The planner prices shared materials exactly, but tries every split of them,
    // which gets slow for large amounts. If this fails, measure it (ADR-004).
    const uses = CRATES.flatMap((c) => c.fills.map((f) => f.itemId));
    expect(new Set(uses).size).toBe(uses.length);
  });
});

describe("rewards", () => {
  it("are different items with a sensible cost", () => {
    const ids = REWARDS.flatMap((r) => (r.hordeItemId ? [r.itemId, r.hordeItemId] : [r.itemId]));
    expect(new Set(ids).size).toBe(ids.length);
    for (const reward of REWARDS) {
      expect(wholeAbove(reward.favor, 15), reward.name).toBe(true);
      expect(reward.favor % 5, reward.name).toBe(0);
      expect(reward.favor, reward.name).toBeLessThanOrEqual(6000);
      if (reward.copper !== undefined) expect(wholeAbove(reward.copper, 1), reward.name).toBe(true);
    }
  });

  it("count what the vendors sell", () => {
    const recipes = REWARDS.filter((r) => r.kind === "recipe");
    expect(Object.fromEntries(PROFESSIONS.map((p) => [p, recipes.filter((r) => r.profession === p).length]))).toEqual({
      Alchemy: 29,
      Blacksmithing: 64,
      Cooking: 6,
      Enchanting: 40,
      Engineering: 28,
      Leatherworking: 81,
      Tailoring: 67,
    });
    expect(REWARDS).toHaveLength(327);
  });

  it("have a profession, a skill and the right prefix when they are recipes", () => {
    const prefix = {
      Alchemy: "Recipe",
      Blacksmithing: "Plans",
      Cooking: "Recipe",
      Enchanting: "Formula",
      Engineering: "Schematic",
      Leatherworking: "Pattern",
      Tailoring: "Pattern",
    };
    for (const recipe of REWARDS.filter((r) => r.kind === "recipe")) {
      expect(recipe.name.startsWith(`${prefix[recipe.profession!]}: `), recipe.name).toBe(true);
      expect(recipe.skill, recipe.name).toBeGreaterThan(0);
      expect(recipe.skill, recipe.name).toBeLessThanOrEqual(300);
      expect([null, "Friendly", "Honored"], recipe.name).toContain(recipe.standing);
    }
  });

  it("cost the same for the same profession and standing step", () => {
    // Each profession has one price per step, except the last step of some.
    for (const profession of PROFESSIONS) {
      for (const standing of [null, "Friendly"] as const) {
        const costs = REWARDS.filter((r) => r.kind === "recipe" && r.profession === profession && r.standing === standing).map((r) => r.favor);
        expect(new Set(costs).size, `${profession} ${standing}`).toBe(1);
      }
    }
  });
});

it("has a vendor for every profession in both camps", () => {
  const npcs = Object.values(CAMPS).flatMap((c) => [c.handIn, c.goods, c.mount, c.tools, ...Object.values(c.recipes)]);
  expect(npcs).toHaveLength(22);
  expect(new Set(npcs.map((n) => n.npcId)).size).toBe(22);
  if (LIMITS.cratesPerDay !== null) expect(wholeAbove(LIMITS.cratesPerDay, 1)).toBe(true);
});
