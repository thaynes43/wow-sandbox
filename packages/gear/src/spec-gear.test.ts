import { describe, expect, it } from "vitest";
import { matchPieces } from "./spec-gear.js";
import { containerName, EQUIPMENT_SLOTS, FITS, slotName, type Place } from "./slots.js";

// Which owned copy is a piece of a spec's gear. No database.

type Piece = Parameters<typeof matchPieces>[0][number];
type Owned = Parameters<typeof matchPieces>[1][number];
const link = { enchantId: null, gemIds: [], bonusIds: [], linkKnown: true };
const piece = (slot: number, itemId: number, over: Partial<Piece> = {}): Piece => ({ slot, itemId, ...link, ...over });
const copy = (place: Place, itemId: number, over: Partial<Owned> = {}): Owned => ({ place, itemId, ...link, container: 0, slot: 1, characterId: "c", accountId: null, ...over });
const places = (pieces: Piece[], copies: Owned[]) => matchPieces(pieces, copies).map(({ copy: c }) => (c ? `${c.place}${c.enchantId ? "+" : ""}` : null));

describe("the copy that is a piece", () => {
  it("has the same link before it is only the same item", () => {
    expect(places([piece(16, 5, { enchantId: 9 })], [copy("equipped", 5, { slot: 16 }), copy("bank", 5, { enchantId: 9 })])).toEqual(["bank+"]);
    // Enchanted anew since it was last worn.
    expect(places([piece(16, 5, { enchantId: 9 })], [copy("bags", 5, { enchantId: 8 })])).toEqual(["bags+"]);
    // Another suffix is another item.
    expect(places([piece(16, 5, { bonusIds: [1] })], [copy("bags", 5, { bonusIds: [2] })])).toEqual([null]);
  });

  it("is worn before it is in the bags, and in the bags before a bank", () => {
    const all = (["account_bank", "bank", "bags", "equipped"] as const).map((p) => copy(p, 5));
    expect(places([piece(1, 5)], all)).toEqual(["equipped"]);
    expect(places([piece(1, 5)], all.slice(0, 3))).toEqual(["bags"]);
    expect(places([piece(1, 5)], all.slice(0, 1))).toEqual(["account_bank"]);
  });

  it("is one piece only: a pair needs two", () => {
    expect(places([piece(11, 5), piece(12, 5)], [copy("equipped", 5, { slot: 11 })])).toEqual(["equipped", null]);
    const pair = [copy("equipped", 5, { slot: 12 }), copy("equipped", 5, { slot: 11 })];
    expect(matchPieces([piece(11, 5), piece(12, 5)], pair).map(({ copy: c }) => c!.slot)).toEqual([11, 12]);
  });

  it("is found by the item alone where the game said no more, after those that are sure", () => {
    const pieces = [piece(16, 5, { linkKnown: false }), piece(17, 5, { enchantId: 9 })];
    expect(places(pieces, [copy("bags", 5, { enchantId: 9 }), copy("bank", 5, { enchantId: 7 })])).toEqual(["bank+", "bags+"]);
    expect(places([piece(16, 5, { enchantId: 9, bonusIds: [1] })], [copy("bank", 5, { linkKnown: false })])).toEqual(["bank"]);
  });
});

it("every equipment slot, bag and tab has a name", () => {
  expect(EQUIPMENT_SLOTS.map(([slot]) => slot).sort((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, i) => i));
  expect([slotName(0), slotName(11), slotName(18)]).toEqual(["Ammo", "Finger 1", "Ranged"]);
  expect([-1, 0, 1, 4, 5].map((n) => containerName("bags", n))).toEqual(["Keyring", "Backpack", "Bag 1", "Bag 4", "Reagent bag"]);
  expect([containerName("bank", 6), containerName("bank", 14), containerName("account_bank", 15), containerName("equipped", 0)]).toEqual(["Tab 1", "Tab 9", "Tab 1", null]);
  expect(FITS.main_hand).toContain("TWOHWEAPON");
});
