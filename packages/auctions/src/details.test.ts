import { describe, expect, it } from "vitest";
import { DETAIL_LIMITS, itemLine, parseCategory, parseDetails } from "./details.js";
import { itemRecord, type MadeUpItem } from "./testing/item-record.js";

// Reading a tooltip out of Blizzard's item record. Every item here is made up.

const boots: MadeUpItem = {
  id: 900010,
  name: "Made-up Boots",
  quality: "RARE",
  class: [4, "Armor"],
  subclass: [1, "Cloth"],
  slot: ["FEET", "Feet"],
  level: 41,
  requiredLevel: 36,
  bind: "Binds when equipped",
  armor: 44,
  stats: [["Agility", 7], ["Stamina", 5]],
  bonuses: [["Frost Damage", 9]],
  durability: 35,
  sell: 1234,
};
const pattern: MadeUpItem = {
  id: 900011,
  name: "Pattern: Made-up Boots",
  quality: "RARE",
  class: [9, "Recipe"],
  subclass: [2, "Tailoring"],
  bind: "Binds when picked up",
  skill: ["Tailoring", 180],
  flavor: "Teaches you how to craft Made-up Boots.",
  makes: boots,
  materials: [[900500, "Made-up Cloth", 6], [900501, "Made-up Thread", 1]],
};
const parse = (item: MadeUpItem) => parseDetails(item.id, itemRecord(item))!;

describe("item details", () => {
  it("keep the lines of the tooltip, green stats apart, and nothing for what the record leaves out", () => {
    expect(parse(boots)).toEqual({
      id: 900010,
      name: "Made-up Boots",
      quality: 3,
      bind: "Binds when equipped",
      slot: "Feet",
      type: "Cloth",
      armor: "44 Armor",
      stats: ["+7 Agility", "+5 Stamina"],
      bonuses: ["+9 Frost Damage"],
      durability: "Durability 35 / 35",
      needs: ["Requires Level 36"],
      sell: 1234,
    });
    expect(parseDetails(900001, { id: 900001, name: "Bare" })).toEqual({ id: 900001, name: "Bare" });
  });

  it("show what a recipe makes and which materials it takes", () => {
    const details = parse(pattern);
    expect(details.recipe?.item).toEqual(parse(boots));
    expect(details.recipe?.materials).toEqual([
      { id: 900500, name: "Made-up Cloth", quantity: 6 },
      { id: 900501, name: "Made-up Thread", quantity: 1 },
    ]);
    expect(details.needs).toEqual(["Requires Tailoring (180)"]);
    // Said better by the item itself.
    expect(details.flavor).toBeUndefined();
  });

  it("treat a record for another item, or without a name, as no record", () => {
    expect(parseDetails(900010, itemRecord({ ...boots, id: 900012 }))).toBeUndefined();
    expect(parseDetails(900010, itemRecord({ ...boots, name: " \n" }))).toBeUndefined();
    for (const junk of [null, "text", [], 7, {}]) expect(parseDetails(900010, junk)).toBeUndefined();
  });

  it("survive fields of the wrong shape", () => {
    const record = itemRecord(pattern);
    const preview = record.preview_item as Record<string, unknown>;
    Object.assign(preview, { stats: "many", spells: [null, 3, { description: 5 }], requirements: [], recipe: { item: { name: "No id" }, reagents: {} } });
    expect(parseDetails(pattern.id, record)).toEqual({
      id: 900011,
      name: "Pattern: Made-up Boots",
      quality: 3,
      bind: "Binds when picked up",
      flavor: "Teaches you how to craft Made-up Boots.",
    });
  });

  it("keep markup as plain characters and drop what a database or a page cannot hold", () => {
    const details = parse({ ...boots, effects: ["Use: <b>Glow</b>\u0000\tnow.\r\n\r\n\r\n\r\nTwice\ud83d."], flavor: "a\u0007b" });
    expect(details.effects).toEqual(["Use: <b>Glow</b> now.\n\nTwice."]);
    expect(details.flavor).toBe("ab");
  });

  it("are bounded", () => {
    const long = "x\"".repeat(5000);
    const huge = parse({
      ...pattern,
      name: long,
      bind: long,
      stats: Array.from({ length: 90 }, () => [long, 1] as [string, number]),
      effects: Array.from({ length: 90 }, () => long),
      flavor: long,
      makes: { ...boots, name: long, effects: Array.from({ length: 90 }, () => long), stats: Array.from({ length: 90 }, () => [long, 1] as [string, number]) },
      materials: Array.from({ length: 90 }, (_, i) => [900500 + i, long, 1] as [number, string, number]),
    });
    expect(huge.name).toHaveLength(DETAIL_LIMITS.name);
    expect(huge.name.endsWith("…")).toBe(true);
    expect(huge.effects).toHaveLength(DETAIL_LIMITS.effects);
    expect(huge.effects![0]).toHaveLength(DETAIL_LIMITS.effect);
    expect(huge.recipe!.materials).toHaveLength(DETAIL_LIMITS.materials);
    // The database refuses more than 100,000 (migration 0005).
    expect(JSON.stringify(huge).length).toBeLessThan(90_000);
  });
});

describe("the category of an item", () => {
  it("comes from Blizzard's class, subclass, slot and levels", () => {
    expect(parseCategory(itemRecord(boots))).toEqual({
      classId: 4,
      className: "Armor",
      subclassId: 1,
      subclassName: "Cloth",
      inventoryType: "FEET",
      itemLevel: 41,
      requiredLevel: 36,
    });
  });

  it("is empty where Blizzard gives none, and class 0 is a class", () => {
    const empty = { classId: null, className: null, subclassId: null, subclassName: null, inventoryType: null, itemLevel: null, requiredLevel: null };
    expect(parseCategory({ id: 1, name: "Bare", level: "high", item_class: { id: -1 }, inventory_type: { type: "not a code" } })).toEqual(empty);
    expect(parseCategory({ item_class: { id: 0, name: "Consumable" } })).toEqual({ ...empty, classId: 0, className: "Consumable" });
  });
});

describe("the line on what an item does", () => {
  const recipe = (makes: MadeUpItem) => itemLine(parse({ ...pattern, makes }));
  const plain = { id: 900020, name: "Made-up Thing" };

  it("gives a made armour piece's slot, type and stats", () => {
    expect(itemLine(parse(pattern))).toBe("Feet · Cloth · +7 Agility, +5 Stamina, +9 Frost Damage");
    expect(recipe({ ...boots, stats: [], bonuses: [] })).toBe("Feet · Cloth · 44 Armor");
  });

  it("gives a made potion's effect without its label and cooldown", () => {
    expect(recipe({ ...plain, effects: ["Use: Drink to gain 25 Agility. Lasts for 1 hour. (3 Sec Cooldown)"] })).toBe("Drink to gain 25 Agility. Lasts for 1 hour.");
    expect(recipe({ ...plain, effects: ["Use: Stops time. (1 Min 30 Sec Cooldown)"] })).toBe("Stops time.");
  });

  it("gives a weapon's damage and a bag's size", () => {
    const weapon = { damage: "10 - 20 Damage", speed: "Speed 2.00", dps: "(7.5 damage per second)" };
    expect(recipe({ ...plain, slot: ["THROWN", "Thrown"], subclass: [16, "Thrown"], weapon, stats: [["Strength", 2]], effects: ["Chance on hit: Stun the target."] })).toBe(
      "Thrown · 7.5 damage per second · +2 Strength · Chance on hit: Stun the target.",
    );
    expect(recipe({ ...plain, slot: ["BAG", "Bag"], subclass: [1, "Reagent Bag"], bag: "12 Slot Reagent Bag" })).toBe("12 Slot Reagent Bag");
  });

  it("gives an enchant's effect, which makes no item", () => {
    const effects = ["Use: Teaches you how to permanently enchant gloves to give +15 Strength."];
    expect(itemLine(parse({ ...pattern, makes: undefined, effects }))).toBe("Permanently enchant gloves to give +15 Strength.");
  });

  it("gives other items their effect or text, and nothing when there is only a slot", () => {
    expect(itemLine(parse({ ...plain, effects: ['Use: Unlocks the "Made-up" title.\n\nNeeds 300 skill.'] }))).toBe('Unlocks the "Made-up" title.');
    expect(itemLine(parse({ ...plain, flavor: "Says how to get a toy." }))).toBe("Says how to get a toy.");
    expect(itemLine(parse({ ...plain, slot: ["TABARD", "Tabard"], hideSubclass: true }))).toBeNull();
    expect(recipe({ ...plain, reagent: true })).toBe("Crafting Reagent");
  });
});
