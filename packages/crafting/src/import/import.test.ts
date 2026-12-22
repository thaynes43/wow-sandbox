import { describe, expect, it } from "vitest";
import type { RecipeSource, SourceId } from "../data/types.js";
import { readOrigins, readSkills } from "./att.js";
import { buildRecipes, formatRecipeFile } from "./build.js";
import { parseCsv } from "./csv.js";
import { readGathering } from "./gathering.js";
import { countOf, readGameTables, type GameTables } from "./game.js";
import { parseCategories, parseLuaValue } from "./lua.js";
import { changeReport, compareRecipes, gatheringChanges } from "./report.js";

// The import on small made-up tables in the shape of the real ones.

const source: RecipeSource = { name: "Test", url: "https://example.org", build: "1.60.1.1", dated: "2026-12-22", version: "abcdef0123", license: "none" };
const sources: Record<SourceId, RecipeSource> = { game: source, att: source, checked: source };

const REAGENTS = Array.from({ length: 8 }, (_, k) => k);
const reagents = (SpellID: string, list: [number, number][]) => ({
  SpellID,
  ...Object.fromEntries(REAGENTS.flatMap((k) => [[`Reagent_${k}`, String(list[k]?.[0] ?? 0)], [`ReagentCount_${k}`, String(list[k]?.[1] ?? 0)]])),
});
const ability = (Spell: string, more: Record<string, string> = {}) => ({ SkillLine: "164", Spell, TradeSkillCategoryID: "1", AcquireMethod: "0", TrivialSkillLineRankLow: "50", ...more });
const create = (SpellID: string, item: number, base = "1", variance = "0") => ({ SpellID, Effect: "24", EffectItemType: String(item), EffectBasePointsF: base, Variance: variance });
const item = (id: number, name: string, more: Record<string, string> = {}) => ({ ID: String(id), Display_lang: name, OverallQualityID: "1", Bonding: "0", BuyPrice: "0", VendorStackCount: "1", RequiredSkillRank: "0", ...more });

const tables = (): GameTables => ({
  SkillLine: [
    { ID: "164", DisplayName_lang: "Blacksmithing" },
    { ID: "40", DisplayName_lang: "Poisons" },
  ],
  SkillLineAbility: [
    ability("1"),
    ability("2", { AcquireMethod: "1" }),
    ability("3"),
    ability("4", { TradeSkillCategoryID: "2" }),
    ability("5"),
    ability("6"),
    ability("7"),
    ability("8", { SkillLine: "40" }),
    ability("9"),
  ],
  TradeSkillCategory: [
    { ID: "1", Name_lang: "Swords" },
    { ID: "2", Name_lang: "SEASON OF DISCOVERY" },
  ],
  SpellName: ["Sword", "Bar", "Gloves", "Old Rune", "Hidden Helm", "Lost Helm", "Refill", "Poison", "No Materials"].map((n, i) => ({ ID: String(i + 1), Name_lang: n })).concat({ ID: "9788", Name_lang: "Armorsmith" }),
  SpellReagents: [
    reagents("1", [[101, 5], [102, 1], [103, 0]]),
    reagents("2", [[104, 1]]),
    reagents("3", [[101, 2]]),
    reagents("4", [[101, 1]]),
    reagents("5", [[101, 1]]),
    reagents("6", [[101, 1]]),
    reagents("7", [[107, 1], [101, 1]]),
    reagents("8", [[101, 1]]),
  ],
  SpellEffect: [create("1", 201), create("2", 101, "2", "1"), create("3", 202, "0"), create("4", 203), create("5", 901), create("6", 902), create("7", 107), create("8", 204)],
  SpellTotems: [{ SpellID: "1", RequiredTotemCategoryID_0: "15", RequiredTotemCategoryID_1: "0", Totem_0: "102", Totem_1: "0" }],
  TotemCategory: [{ ID: "15", Name_lang: "Blacksmith Hammer" }],
  SpellCastingRequirements: [{ SpellID: "1", RequiresSpellFocus: "1" }],
  SpellFocusObject: [{ ID: "1", Name_lang: "Anvil" }],
  SpellCooldowns: [
    { SpellID: "1", RecoveryTime: "0", CategoryRecoveryTime: "82800000" },
    { SpellID: "3", RecoveryTime: "1500", CategoryRecoveryTime: "0" },
  ],
  SpellCategories: [{ SpellID: "1", Category: "310" }],
  ItemSparse: [
    item(101, "Test Bar"),
    item(102, "Test Flux", { BuyPrice: "20", VendorStackCount: "5" }),
    item(103, "Test Dust"),
    item(104, "Test Ore"),
    item(107, "Test Mortar"),
    item(201, "Test Sword", { Bonding: "1", OverallQualityID: "3" }),
    item(202, "Test Gloves"),
    item(301, "Plans: Test Gloves", { RequiredSkillRank: "35" }),
  ],
  ItemEffect: [
    { ID: "1", TriggerType: "6", SpellID: "3" },
    { ID: "2", TriggerType: "0", SpellID: "1" },
    { ID: "3", TriggerType: "6", SpellID: "5" },
  ],
  ItemXItemEffect: [
    { ItemEffectID: "1", ItemID: "301" },
    { ItemEffectID: "1", ItemID: "999" },
    { ItemEffectID: "2", ItemID: "101" },
    { ItemEffectID: "3", ItemID: "302" },
  ],
});

const ATT = `
local h,i,n,prof,q,r=_.CreateCustomHeader,_.CreateItem,_.CreateNPC;
categories.Professions=
h(-44,{g={prof(164,{r(1,{learnedAt=40,requireSkill=164})})}});
categories.Zones=
h(-732,{OnTooltip=function(t) if t.x then for k,v in pairs(t) do print("end") end end end,g={
h(-58,{n(340,{description="Sells \\"plans\\".",g={i(301,{cost={{"c",3402,45}}}),r(5,{itemID=302,learnedAt=60,requireSkill=9788})}})}), -- a comment
(_.OnInitDB.Special)(q(77,{g={r(3,{itemID=301})}}))}});
end)`;

const build = (t = tables(), skills = new Map([[1, 40], [5, 60]])) => {
  const game = readGameTables(t);
  const byItem = new Map(game.recipes.flatMap((r) => r.taughtBy.map((id): [number, number[]] => [id, [r.id]])));
  return buildRecipes(game, readOrigins([ATT], new Set(game.recipes.map((r) => r.id)), byItem), skills, sources);
};

describe("csv", () => {
  it("reads quotes, commas and line breaks in fields", () => {
    expect(parseCsv('﻿ID,Name\r\n1,"A ""b"", c"\n2,"two\nlines"\n')).toEqual([
      { ID: "1", Name: 'A "b", c' },
      { ID: "2", Name: "two\nlines" },
    ]);
  });
  it("refuses a file that is cut short", () => {
    expect(() => parseCsv('ID,Name\n1,"open')).toThrow(/quoted/);
    expect(() => parseCsv("ID,Name\n1")).toThrow(/row 2/);
  });
});

describe("lua", () => {
  it("reads calls, tables, keys and negative numbers, and skips functions", () => {
    expect(parseLuaValue('f(-3,{a=1,["b"]="x",function() if true then return end end,g(2)})')).toMatchObject({
      type: "call",
      name: "f",
      args: [-3, { type: "table", list: [{ type: "name" }, { type: "call", name: "g", args: [2] }] }],
    });
  });
  it("finds every category in a file", () => {
    expect([...parseCategories(ATT).keys()]).toEqual(["Professions", "Zones"]);
  });
  it("refuses what it does not know instead of guessing", () => {
    expect(() => parseLuaValue("f(1 + 2)")).toThrow(/Lua/);
  });
});

describe("the game's tables", () => {
  it("give materials, result, tools, place and cooldown, and drop materials with amount 0", () => {
    expect(build().file.recipes.find((r) => r.id === 1)).toEqual({
      id: 1,
      name: "Sword",
      profession: "Blacksmithing",
      makes: 201,
      count: 1,
      materials: [[101, 5], [102, 1]],
      skill: 40,
      tools: ["Blacksmith Hammer", "Test Flux"],
      place: "Anvil",
      cooldown: 82_800,
      cooldownGroup: 310,
      taughtBy: [],
      learned: ["trainer"],
      sources: ["game", "att"],
    });
  });

  it("read the amount: 0 means 1, and a variance makes a range", () => {
    expect(countOf(0, 0)).toEqual({ count: 1 });
    expect(countOf(200, 0)).toEqual({ count: 200 });
    expect(countOf(2, 1)).toEqual({ count: 2, range: [1, 3] });
    expect(countOf(3, 0.66666668653)).toEqual({ count: 3, range: [2, 4] });
  });

  it("stop when a column is gone", () => {
    const t = tables();
    for (const row of t.ItemSparse) delete row.Bonding;
    expect(() => readGameTables(t)).toThrow(/Bonding/);
  });
});

describe("what goes in", () => {
  it("leaves out old game modes, other skills, refills, and lost items nobody can learn to make", () => {
    const built = build();
    expect(built.file.recipes.map((r) => r.name)).toEqual(["Sword", "Bar", "Gloves", "Hidden Helm"]);
    expect(built.withoutRecord).toEqual(["Lost Helm"]);
    expect(built.refills).toEqual(["Refill"]);
  });

  it("takes the skill from the recipe item, the start of the profession, or AllTheThings", () => {
    const by = Object.fromEntries(build().file.recipes.map((r) => [r.name, r]));
    expect(by.Gloves).toMatchObject({ skill: 35, learned: ["favor", "quest"], taughtBy: [301] });
    expect(by.Bar).toMatchObject({ skill: 1, learned: ["start"], sources: ["game"], count: 2, range: [1, 3] });
    expect(by["Hidden Helm"]).toMatchObject({ skill: 60, learned: ["vendor"], spec: "Armorsmith", taughtBy: [302] });
  });

  it("names items without a record after the recipe", () => {
    const names = new Map(build().file.items.map((i) => [i.id, i]));
    expect(names.get(901)).toEqual({ id: 901, name: "Hidden Helm", quality: null });
    expect(names.get(302)).toEqual({ id: 302, name: "Recipe: Hidden Helm", quality: null });
    expect(names.get(201)).toEqual({ id: 201, name: "Test Sword", quality: 3, binds: true });
  });

  it("asks for a check when a trainer's skill is the yellow skill or more", () => {
    expect(build(tables(), new Map([[1, 50], [5, 60]])).toCheck.map((r) => r.name)).toEqual(["Sword", "Hidden Helm"]);
    expect(build(tables(), new Map([[1, 40], [5, 49]])).toCheck).toEqual([]);
  });

  it("caps a skill nobody can have and marks it", () => {
    expect(build(tables(), new Map([[1, 320]])).file.recipes[0]).toMatchObject({ skill: 300, skillUnsure: true });
  });
});

describe("the next import", () => {
  it("writes one recipe per line and reads back the same", () => {
    const { file } = build();
    const text = formatRecipeFile(file);
    expect(JSON.parse(text)).toEqual(JSON.parse(JSON.stringify(file)));
    expect(text.split("\n").filter((l) => l.includes('"materials"'))).toHaveLength(file.recipes.length);
  });

  it("says what is new, gone and changed, in names", () => {
    const before = build().file;
    const t = tables();
    t.SpellReagents[0] = reagents("1", [[101, 6], [102, 1]]);
    t.SkillLineAbility = t.SkillLineAbility.filter((a) => a.Spell !== "2");
    t.SpellReagents.push(reagents("9", [[104, 3]]));
    t.SpellEffect.push(create("9", 202));
    const after = build(t).file;
    expect(compareRecipes(before, after)).toMatchObject({ added: [{ id: 9 }], removed: [{ id: 2 }], changed: [{ recipe: { id: 1 } }] });
    const report = changeReport(before, after);
    expect(report).toContain("Sword (Blacksmithing, 1): materials: 5 Test Bar, 1 Test Flux -> 6 Test Bar, 1 Test Flux");
    expect(report).toContain("### Gone: 1\n- Bar (Blacksmithing, 2)");
    expect(changeReport(before, before)).toContain("No recipe changed.");
  });

  it("says what changed about where materials come from", () => {
    const file = build().file;
    const before = { ...file, gathering: [{ id: 104, by: "Mining" as const, skill: 65 }, { id: 102, by: "Loot" as const }] };
    const after = { ...file, gathering: [{ id: 104, by: "Mining" as const, skill: 70, rare: true as const }] };
    expect(gatheringChanges(before, after)).toEqual(["Test Ore (104), Mining: skill 65 -> skill 70, rare true", "Test Flux (102), Loot: plain -> none"]);
    expect(changeReport(before, after)).toContain("### Where materials come from: 2");
    expect(gatheringChanges(before, before)).toEqual([]);
  });

  it("reads the skill list", () => {
    expect([...readSkills("for a in pairs({\n\t[2329] = 15,\t-- Elixir\n\t[3170] = 15,\n})")]).toEqual([[2329, 15], [3170, 15]]);
  });
});

describe("where materials come from", () => {
  const GATHERED = `
categories.Professions=
h(-44,{g={prof(182,{h(-647,{g={
o(1,{sym={{"gather","itemID",11,12}}}),
o(2,{learnedAt=70,sym={{"gather","itemID",13,12}},description="Weed is a rare spawn."}),
o(3,{learnedAt=50,sym={{"gather","itemID",12}}}),
o(4,{awp=16001,sym={{"gather","itemID",14}}})}})})}});
categories.Craftables=
h(-23,{g={prof(182,{ah(2366,{g={i(11),i(12),i(14)}}),flt(50,{i(15)})}),prof(186,{ah(2656,{i(16)}),sp(2575,{i(17,{description="The droprate is low."})})}),
prof(356,{i(18),flt(50,{i(15)})}),prof(333,{ah(13262,{g={i(19,{description="From all rare (blue) quality gear."}),i(20,{description="From uncommon gear."})}})})}});
categories.WorldDrops=
h(-698,{flt(56,{i(21),i(22,{g={i(23)}})}),flt(1,{i(24)})});
categories.Instances=
h(-75,{inst(1,{h(-63,{i(25)}),prof(393,{i(26)})})});
categories.Zones=
h(-732,{m(1,{h(-63,{i(25),i(27)}),h(-58,{n(5,{i(28)})}),h(-45,{q(6,{g={i(29)}})})})});
categories.Holidays=
h(-36,{h(-587,{i(30)})});
end)`;
  const ids = Array.from({ length: 20 }, (_, i) => i + 11);
  const read = (quality: (id: number) => number | null = () => 1) => Object.fromEntries(readGathering([GATHERED], new Set(ids), quality).map(({ id, ...way }) => [id, way]));

  it("reads nodes with their lowest stated skill, and says nothing where a new node states none", () => {
    expect(read()).toMatchObject({ 11: { by: "Herbalism", skill: 1 }, 12: { by: "Herbalism", skill: 1 }, 13: { by: "Herbalism", skill: 70, rare: true } });
    expect(read()[14]).toEqual({ by: "Herbalism" });
  });

  it("takes a profession's own gathering list, not what it crafts or finds in chests", () => {
    expect(read()[15]).toBeUndefined();
    expect(read()[16]).toBeUndefined();
    expect(read()).toMatchObject({ 17: { by: "Mining", rare: true }, 18: { by: "Fishing" }, 19: { by: "Enchanting", rare: true }, 20: { by: "Enchanting" } });
    expect(read()[20]).toEqual({ by: "Enchanting" });
  });

  it("takes drops, and not what vendors, quests or a gear list give", () => {
    expect(read()).toMatchObject({ 21: { by: "Loot" }, 23: { by: "Loot" }, 26: { by: "Skinning", where: "dungeon" }, 30: { by: "Fishing", where: "season" } });
    // Out in the world as well as in a dungeon: not only in a dungeon.
    expect(read()[25]).toEqual({ by: "Loot" });
    for (const id of [24, 28, 29]) expect(read()[id], String(id)).toBeUndefined();
  });

  it("calls a green or better item rare, except what comes from breaking down gear", () => {
    const green = read(() => 2);
    expect(green[21]).toEqual({ by: "Loot", rare: true });
    expect(green[20]).toEqual({ by: "Enchanting" });
  });
});
