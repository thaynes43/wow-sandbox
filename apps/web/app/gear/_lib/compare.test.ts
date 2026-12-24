import { describe, expect, it } from "vitest";
import { EQUIPMENT_SLOTS, type GearPiece, type WornGear } from "@wow/gear";
import { compareGear } from "./compare";

// Which slots the page lists for one or two specs, and what it calls the same piece.

const NOW = Date.parse("2026-12-24T12:00:00Z");
type Where = GearPiece["where"];
const at = (slot: number): Where => ({ place: "equipped", container: 0, slot });
const bank = (slot: number): Where => ({ place: "bank", container: 6, slot });
const piece = (slot: number, itemId: number, where: Where = at(slot), enchant: number | null = null): GearPiece => ({
  slot,
  where,
  item: { itemId, name: `Item ${itemId}`, nameKnown: true, namedBy: "game", quality: 3, category: null, subcategory: null, suffix: null, bonusIds: [], linkKnown: true, itemLevel: 60, requiredLevel: null, slotCode: null, enchant: enchant === null ? null : { id: enchant, name: null }, gems: [], details: null },
});
function gear(pieces: GearPiece[], over: Partial<WornGear> & { hoursAgo?: number } = {}): WornGear {
  const used = new Set(pieces.map((p) => p.slot));
  const { hoursAgo = 0, ignored = [], ...rest } = over;
  const empty = EQUIPMENT_SLOTS.map(([slot]) => slot as number).filter((slot) => !used.has(slot) && !ignored.includes(slot));
  return { from: "last_worn", setName: null, seenAt: new Date(NOW - hoursAgo * 3_600_000), pieces, empty, ignored, ...rest };
}
const compare = (...gears: WornGear[]) => compareGear(gears, EQUIPMENT_SLOTS);
/** A row in short: "5 | empty", or "same 5". */
const row = (result: ReturnType<typeof compare>, slot: number) => {
  const found = result.rows.find((r) => r.slot === slot)!;
  if (found.same) return `same ${found.same.item.itemId}`;
  return found.cells.map((c) => (c.kind === "piece" ? c.piece.item.itemId : c.kind)).join(" | ");
};

describe("the rows", () => {
  it("are the character window's, with empty ones, and a line for shirt, tabard and ammo nobody wears", () => {
    const one = compare(gear([piece(1, 10), piece(19, 11)]));
    expect(one.rows.map((r) => r.slot)).toEqual([1, 2, 3, 15, 5, 19, 9, 10, 6, 7, 8, 11, 12, 13, 14, 16, 17, 18]);
    expect(one.alsoEmpty).toEqual([4, 0]);
    expect([row(one, 1), row(one, 2)]).toEqual(["10", "empty"]);
    // One spec wears a shirt, so the other's empty slot shows.
    expect(row(compare(gear([piece(4, 12)]), gear([])), 4)).toBe("12 | empty");
  });

  it("tell an empty slot from the off hand of a two-hander and from what a set leaves alone", () => {
    const twoHander = gear([piece(16, 20)]);
    twoHander.empty = twoHander.empty.filter((slot) => slot !== 17);
    const set = gear([piece(17, 21)], { from: "equipment_set", setName: "Tank", ignored: [16, 1] });
    const both = compare(twoHander, set);
    expect([row(both, 16), row(both, 17), row(both, 1), row(both, 2)]).toEqual(["20 | not_in_set", "two_handed | 21", "empty | not_in_set", "empty | empty"]);
  });
});

describe("the same piece", () => {
  it("is the same copy, also when it was enchanted anew: it shows as it was seen last", () => {
    const now = piece(10, 30, at(10), 2);
    const before = piece(10, 30, at(10), 1);
    expect(compare(gear([now]), gear([before], { hoursAgo: 72 })).rows.find((r) => r.slot === 10)!.same).toBe(now);
    expect(compare(gear([before], { hoursAgo: 72 }), gear([now])).rows.find((r) => r.slot === 10)!.same).toBe(now);
  });

  it("is not another copy of the same item", () => {
    expect(row(compare(gear([piece(16, 40, at(16))]), gear([piece(16, 40, bank(3))])), 16)).toBe("40 | 40");
    expect(row(compare(gear([piece(16, 40, null)]), gear([piece(16, 40, bank(3))])), 16)).toBe("40 | 40");
  });

  it("is told by its looks when it is in no place that was seen", () => {
    expect(row(compare(gear([piece(1, 50, null, 7)]), gear([piece(1, 50, null, 7)])), 1)).toBe("same 50");
    expect(row(compare(gear([piece(1, 50, null, 7)]), gear([piece(1, 50, null, 8)])), 1)).toBe("50 | 50");
  });

  it("is found when rings or trinkets changed places, with what goes with the other slot", () => {
    const main = gear([piece(11, 60), piece(12, 61), piece(13, 62), piece(14, 63)]);
    const off = gear([piece(11, 61, at(12)), piece(12, 60, at(11)), piece(14, 62, at(13))], { ignored: [13] });
    const both = compare(main, off);
    expect([row(both, 11), row(both, 12), row(both, 13), row(both, 14)]).toEqual(["same 60", "same 61", "same 62", "63 | not_in_set"]);
  });

  it("stays where it is when changing places gains nothing", () => {
    const pair = compare(gear([piece(11, 60), piece(12, 61)]), gear([piece(11, 60, at(11)), piece(12, 64, bank(1))]));
    expect([row(pair, 11), row(pair, 12)]).toEqual(["same 60", "61 | 64"]);
    // Hands are not a pair: which weapon is in which matters.
    expect(row(compare(gear([piece(16, 70), piece(17, 71)]), gear([piece(16, 71, at(17)), piece(17, 70, at(16))])), 16)).toBe("70 | 71");
  });
});
