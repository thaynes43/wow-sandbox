import { describe, expect, it } from "vitest";
import { readItemString } from "./item-string.js";

describe("an item link", () => {
  it("gives the item, its enchant, gems and bonus ids", () => {
    expect(readItemString("item:12345::::::::60:::::")).toEqual({ itemId: 12345, enchantId: null, gemIds: [], bonusIds: [] });
    expect(readItemString("item:12345:1900:11:0:13::::60:1482:::2:12718:7:::")).toEqual({ itemId: 12345, enchantId: 1900, gemIds: [11, 13], bonusIds: [12718, 7] });
    expect(readItemString("item:12345")).toEqual({ itemId: 12345, enchantId: null, gemIds: [], bonusIds: [] });
  });

  it("takes nothing from the fields behind, which can name a player", () => {
    const link = "item:12345::::::::60:::::1:28:2000:Player-1-0000000A:Madeup";
    expect(JSON.stringify(readItemString(link))).not.toMatch(/Player|Madeup|2000/);
  });

  it("is read strictly", () => {
    for (const bad of [
      "",
      "12345",
      "Item:12345",
      " item:12345",
      "spell:12345",
      "item:",
      "item:0",
      "item:-5",
      "item:1e3",
      "item:0x10",
      "item:99999999999",
      "|Hitem:12345|h[X]|h",
      "item:12345:abc",
      "item:12345:-7",
      "item:12345::x",
      "item:12345::::::::60::::9999:1",
      "item:12345::::::::60::::2:7",
      "item:12345::::::::60::::1:<b>",
    ]) {
      expect(readItemString(bad), bad).toBeNull();
    }
  });
});
