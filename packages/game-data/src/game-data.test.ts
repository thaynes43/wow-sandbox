import { describe, expect, it } from "vitest";
import { parseReference } from "@wow/db/reference";
import { readAttItems } from "./att-items.js";
import { parseCsv } from "./csv.js";
import { formatFiles, ITEMS_TABLE, readItems, SUFFIXES_TABLE } from "./files.js";
import { buildGameItems, type ItemTables } from "./items.js";
import { compareItems, itemReport } from "./report.js";

// The item import on small made-up tables in the shape of the real ones.

const item = (ID: number, ClassID: number, SubclassID: number, InventoryType: number) => ({ ID: `${ID}`, ClassID: `${ClassID}`, SubclassID: `${SubclassID}`, InventoryType: `${InventoryType}` });
const described = (ID: number, name: string, quality = 1, level = 1, required = 0) => ({ ID: `${ID}`, Display_lang: name, OverallQualityID: `${quality}`, ItemLevel: `${level}`, RequiredLevel: `${required}` });
const bonus = (id: number, words: string, Type = "5") => ({ ParentItemBonusListID: `${id}`, Type, Value_0: words });

const tables = (): ItemTables => ({
  Item: [item(3, 4, 0, 11), item(1, 2, 7, 13), item(2, 7, 9, 0), item(4, 4, 1, 16), item(5, 7, 9, 0)],
  ItemSparse: [described(1, "Test Sword", 2, 20, 15), described(2, "Test  Leaf")],
  ItemClass: [
    { ClassID: "2", ClassName_lang: "Weapon" },
    { ClassID: "4", ClassName_lang: "Armor" },
    { ClassID: "7", ClassName_lang: "Trade Goods" },
    { ClassID: "18", ClassName_lang: "Test Token" },
  ],
  ItemSubClass: [
    { ClassID: "2", SubClassID: "7", DisplayName_lang: "Sword", DisplayFlags: "0" },
    { ClassID: "4", SubClassID: "0", DisplayName_lang: "Miscellaneous", DisplayFlags: "1" },
    { ClassID: "4", SubClassID: "1", DisplayName_lang: "Cloth", DisplayFlags: "0" },
    { ClassID: "7", SubClassID: "9", DisplayName_lang: "Herb", DisplayFlags: "3" },
    { ClassID: "7", SubClassID: "-1", DisplayName_lang: "NewItem", DisplayFlags: "1" },
    { ClassID: "99", SubClassID: "0", DisplayName_lang: "No such class", DisplayFlags: "0" },
  ],
  ItemBonus: [bonus(7001, "50"), bonus(7002, "51"), bonus(7002, "51"), bonus(7003, "52"), bonus(7004, "50", "2")],
  ItemNameDescription: [
    { ID: "50", Description_lang: "of the Otter" },
    { ID: "51", Description_lang: "of Testing" },
    { ID: "52", Description_lang: "Raid Unique" },
  ],
});

const ATT = `
_.ItemDB = {
[1]={class=2,equippable=1,iLvl=21,inventoryType=13,lvl=15,name="Test Blade",q=3,subclass=7},
[2]={class=7,name="Test Leaf",q=1,subclass=9},
[3]={b=1,class=4,equippable=1,iLvl=30,inventoryType=11,lvl=25,name="Ring of \\"q=5\\" Tests",q=3,subclass=0},
[4]={class=4,equippable=1,inventoryType=16,name="Plain  Cloak",subclass=1},
}
`;
const build = (t = tables(), att = ATT) => buildGameItems(t, readAttItems(att));
const sources = { build: { id: "1.60.1.1", dated: "2026-12-18" }, att: { id: "abcdef", dated: "2026-12-22" } };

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

describe("AllTheThings' item list", () => {
  it("is read field by field, and a name cannot pass for one", () => {
    expect(readAttItems(ATT).get(3)).toEqual({ id: 3, name: 'Ring of "q=5" Tests', quality: 3, classId: 4, subclassId: 0, slot: 11, itemLevel: 30, requiredLevel: 25, binds: true });
    expect(readAttItems(ATT).get(4)).toMatchObject({ name: "Plain Cloak", quality: 0, itemLevel: null, requiredLevel: null, binds: false });
  });
  it("is refused when it looks different", () => {
    expect(() => readAttItems("")).toThrow(/0 items/);
    expect(() => readAttItems("[1]={\n[2]={\n")).toThrow(/not understood/);
  });
});

describe("the item list", () => {
  it("takes the game's name where it has one, then AllTheThings', and says which", () => {
    expect(build().items).toEqual([
      { id: 1, name: "Test Sword", quality: 2, classId: 2, subclassId: 7, slot: "WEAPON", itemLevel: 20, requiredLevel: 15, namedBy: "game" },
      { id: 2, name: "Test Leaf", quality: 1, classId: 7, subclassId: 9, slot: "NON_EQUIP", itemLevel: 1, requiredLevel: 0, namedBy: "game" },
      { id: 3, name: 'Ring of "q=5" Tests', quality: 3, classId: 4, subclassId: 0, slot: "FINGER", itemLevel: 30, requiredLevel: 25, namedBy: "allthethings" },
      { id: 4, name: "Plain Cloak", quality: 0, classId: 4, subclassId: 1, slot: "CLOAK", itemLevel: null, requiredLevel: 0, namedBy: "allthethings" },
      // Nobody names it, but its category is known.
      { id: 5, name: null, quality: null, classId: 7, subclassId: 9, slot: "NON_EQUIP", itemLevel: null, requiredLevel: null, namedBy: null },
    ]);
  });

  it("lists where the two disagree", () => {
    expect(build().disagreements.map((d) => [d.id, d.what, d.game, d.att])).toEqual([
      [1, "name", "Test Sword", "Test Blade"],
      [1, "quality", "2", "3"],
      [1, "item level", "20", "21"],
    ]);
  });

  it("keeps the game's category when AllTheThings says another", () => {
    const built = build(tables(), ATT.replace("inventoryType=11", "inventoryType=12"));
    expect(built.items.find((i) => i.id === 3)).toMatchObject({ slot: "FINGER", namedBy: "allthethings" });
    expect(built.disagreements).toContainEqual({ id: 3, name: 'Ring of "q=5" Tests', what: "category or slot", game: "4.0, slot 11", att: "4.0, slot 12" });
  });

  it("has the categories, hidden ones marked, and only suffixes that end a name", () => {
    const withToken = tables();
    withToken.Item.push(item(6, 18, 0, 0));
    expect(build(withToken).categories.map((c) => [c.className, c.subclassName, c.hidden])).toEqual([
      ["Weapon", "Sword", false],
      ["Armor", "Miscellaneous", true],
      ["Armor", "Cloth", false],
      ["Trade Goods", "Herb", true],
      // A class without subclasses goes by its own name.
      ["Test Token", "Test Token", true],
    ]);
    expect(build().suffixes).toEqual([
      { id: 7001, name: "of the Otter" },
      { id: 7002, name: "of Testing" },
    ]);
  });

  it("stops on a slot, a column or a suffix it cannot place", () => {
    const slot = tables();
    slot.Item[0]!.InventoryType = "77";
    expect(() => build(slot)).toThrow(/slot 77/);
    const column = tables();
    for (const row of column.ItemSparse) delete (row as Record<string, string>).ItemLevel;
    expect(() => build(column)).toThrow(/ItemLevel/);
    const suffix = tables();
    suffix.ItemBonus.push(bonus(7001, "51"));
    expect(() => build(suffix)).toThrow(/Bonus 7001 has two names/);
  });
});

describe("the files", () => {
  it("say where they are from and read back the same", () => {
    const built = build();
    const files = formatFiles(built, sources);
    expect(files[ITEMS_TABLE]).toContain("Forever build 1.60.1.1 of 2026-12-18");
    expect(files[ITEMS_TABLE]).toMatch(/commit abcdef.*MIT licence, see ALLTHETHINGS-LICENSE/);
    expect(readItems(parseReference(files[ITEMS_TABLE]!))).toEqual(built.items);
    expect(parseReference(files[SUFFIXES_TABLE]!).rows).toEqual([["7001", "of the Otter"], ["7002", "of Testing"]]);
  });
});

describe("the report", () => {
  it("says what is new, gone and changed since the last import", () => {
    const before = build().items;
    const t = tables();
    t.Item = [...t.Item.filter((r) => r.ID !== "5"), item(6, 7, 9, 0)];
    t.ItemSparse[0]!.Display_lang = "Renamed Sword";
    const after = build(t);
    expect(compareItems(before, after.items)).toMatchObject({ added: [{ id: 6 }], removed: [{ id: 5 }], changed: [{ item: { id: 1 }, fields: ["name: Test Sword -> Renamed Sword"] }] });
    const report = itemReport(before, after);
    expect(report).toContain("### Changed: 1\n- Renamed Sword (1): name: Test Sword -> Renamed Sword");
    expect(report).toContain("- Renamed Sword (1): 2, AllTheThings says 3");
    expect(itemReport(before, build())).toContain("No item changed.");
    expect(itemReport(null, build())).toContain("| 5 | 2 | 2 | 1 | 4 | 2 |");
  });
});
