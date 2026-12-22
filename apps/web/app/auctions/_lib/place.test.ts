import { describe, expect, it } from "vitest";
import { placeCard } from "./place";

const box = (left: number, top: number, width: number, height = 20) => ({ left, top, right: left + width, bottom: top + height });
const desktop = { width: 1280, height: 800 };
const phone = { width: 390, height: 844 };
const card = { width: 320, height: 240 };

describe("where an item's card goes", () => {
  it("is beside the name, so the names below stay free", () => {
    expect(placeCard(box(200, 100, 150), card, desktop)).toEqual({ left: 358, top: 100 });
  });

  it("is on the other side near the right edge", () => {
    expect(placeCard(box(1000, 100, 150), card, desktop)).toEqual({ left: 672, top: 100 });
  });

  it("moves up near the bottom edge", () => {
    expect(placeCard(box(200, 780, 150), card, desktop)).toEqual({ left: 358, top: 552 });
  });

  it("is under the name on a phone, or over it near the bottom", () => {
    expect(placeCard(box(40, 100, 150), card, phone)).toEqual({ left: 40, top: 128 });
    expect(placeCard(box(200, 100, 150), card, phone)).toEqual({ left: 62, top: 128 });
    expect(placeCard(box(40, 700, 150), card, phone)).toEqual({ left: 40, top: 452 });
    // A small card would fit beside the button at the end of a row, over the row's own text.
    expect(placeCard(box(340, 100, 32, 32), { width: 170, height: 110 }, phone)).toEqual({ left: 212, top: 140 });
  });

  it("stays inside the window even when it does not fit on either side of the name", () => {
    const tall = { width: 320, height: 700 };
    for (const top of [0, 300, 420, 600, 824]) {
      const at = placeCard(box(40, top, 150), tall, phone);
      expect(at.top).toBeGreaterThanOrEqual(8);
      expect(at.top + tall.height).toBeLessThanOrEqual(phone.height - 8);
    }
    expect(placeCard(box(0, 0, 10), { width: 500, height: 2000 }, phone)).toEqual({ left: 8, top: 8 });
  });
});
