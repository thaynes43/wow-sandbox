import { describe, expect, it } from "vitest";
import { DEAL_RULE, findDeal, gainAfterCut, type DealInput, type DealLevel, type History } from "./rule.js";

// The deal rule on made-up listings. A price is in copper; 10,000 is a gold.

/** Prices cheapest first; a pair is a price and its units, in one auction. */
const listed = (...prices: (number | [price: number, units: number, auctions?: number])[]): DealLevel[] =>
  prices.map((p) => (typeof p === "number" ? { unitPrice: p, quantity: 1, auctions: 1 } : { unitPrice: p[0], quantity: p[1], auctions: p[2] ?? 1 }));
const usually = (unitPrice: number, days = 10, latest = unitPrice): History => ({ unitPrice, days, latest });
const deal = (levels: DealLevel[], rest: Omit<DealInput, "levels"> = {}) => findDeal({ levels, ...rest });

describe("below the usual price", () => {
  it("flags a real bargain, with how many there are and what the lot gains after the cut", () => {
    expect(deal(listed([40_000, 2], [45_000, 1], 98_000, 99_000, 101_000), { usual: usually(100_000) })).toEqual({
      kind: "usual",
      from: 40_000,
      upTo: 45_000,
      units: 3,
      auctions: 2,
      cost: 125_000,
      worth: 99_000, // what the ones left behind ask, since that is below the usual price
      gain: 157_150, // 3 at 9g 90s, less 5%, less 12g 50s
      off: 57.9,
    });
  });

  it("does not call a falling market a bargain", () => {
    const usual = usually(100_000);
    // Everyone asks less than last week, and the cheapest is the least of many.
    expect(deal(listed(50_000, 51_000, 52_000, 54_000, 55_000, 58_000, 61_000, 64_000), { usual })).toBeNull();
    // Three of four sellers ask half: that is the price now, and the fourth is late.
    expect(deal(listed(51_000, 52_000, 54_000, 100_000), { usual })).toBeNull();
    expect(deal(listed(51_000, 52_000, 54_000), { usual })).toBeNull();
    // Old listings still ask the old price, new ones undercut each other below it.
    expect(deal(listed(40_000, 45_000, 50_000, 55_000, 60_000, 65_000, 70_000, 80_000, 100_000, 101_000, 102_000, 103_000, 104_000), { usual })).toBeNull();
    // Hardly anything is listed, but the price already fell day by day.
    expect(deal(listed(42_000), { usual: usually(100_000, 10, 56_000) })).toBeNull();
    // A bargain in that falling market is still one.
    expect(deal(listed(20_000, 51_000, 52_000, 54_000), { usual })).toMatchObject({ units: 1, worth: 52_000 });
  });

  it("lets no single odd listing make a deal or hide one", () => {
    const usual = usually(100_000);
    // One absurdly dear listing does not make the others cheap.
    expect(deal(listed(95_000, 99_000, 100_000, 99_999_999), { usual })).toBeNull();
    // One in between does not hide the bargain below it.
    expect(deal(listed(40_000, 66_000, 97_000, 98_000), { usual })).toMatchObject({ units: 1, from: 40_000, worth: 97_000 });
    // One at a copper is part of the lot and leaves the rest of it alone.
    expect(deal(listed(1, 40_000, 97_000, 98_000), { usual })).toMatchObject({ units: 2, from: 1, upTo: 40_000 });
  });

  it("takes three cheap auctions for the new price, at one price or several, and one big stack for a bargain", () => {
    const usual = usually(100_000);
    const others = [97_000, 98_000, 99_000, 100_000];
    expect(deal(listed([40_000, 2, 2], ...others), { usual })).toMatchObject({ units: 2, auctions: 2 });
    expect(deal(listed([40_000, 3, 3], ...others), { usual })).toBeNull();
    // The first two of three as cheap are no deal of their own.
    expect(deal(listed([30_000, 2, 2], 35_000, ...others), { usual })).toBeNull();
    expect(deal(listed([40_000, 200, 1], ...others), { usual })).toMatchObject({ units: 200, auctions: 1 });
  });

  it("flags nothing while the days are too few, and says nothing about one it cannot judge", () => {
    const lonely = listed(40_000);
    expect(deal(lonely, { usual: usually(100_000, DEAL_RULE.minDays) })).toMatchObject({ kind: "usual" });
    expect(deal(lonely, { usual: usually(100_000, DEAL_RULE.minDays - 1) })).toBeNull();
    expect(deal(lonely)).toBeNull();
    expect(deal([], { usual: usually(100_000) })).toBeNull();
  });

  it("leaves alone an item whose cheapest is always far below the others", () => {
    expect(deal(listed(40_000, 97_000, 98_000, 99_000, 100_000), { usual: usually(41_000) })).toBeNull();
  });

  it("wants gold, not only a percentage", () => {
    expect(deal(listed([1, 20], [5, 90]), { usual: usually(5) })).toBeNull();
    expect(deal(listed([1, 2_000], [5, 90]), { usual: usually(5) })).toMatchObject({ units: 2_000, gain: 7_500 });
  });

  it("values nothing above what a vendor asks for it", () => {
    const levels = listed([30_000, 5], 90_000, 95_000);
    expect(deal(levels, { usual: usually(100_000), vendorSells: 40_000 })).toBeNull();
    expect(deal(levels, { usual: usually(100_000), vendorSells: 80_000 })).toMatchObject({ worth: 80_000 });
  });
});

describe("below the other listings, without enough history", () => {
  const others = [100_000, 101_000, 110_000, 120_000, 140_000] as const;

  it("flags a few listings at half of what several others ask", () => {
    expect(deal(listed([30_000, 3, 2], ...others))).toMatchObject({ kind: "rest", units: 3, auctions: 2, worth: 100_000 });
    expect(deal(listed(51_000, ...others))).toBeNull();
  });

  it("takes many listings at one price for one seller's", () => {
    expect(deal(listed([21_000, 4], [500_000, 40, 40]))).toBeNull();
    expect(deal(listed([21_000, 4], [500_000, 40, 40], 520_000, 530_000))).toBeNull();
  });

  it("makes no deal of a sum too large to count", () => {
    const absurd = [100_000_000_000, 100_000_000_001, 100_000_000_002, 100_000_000_003];
    expect(deal(listed([5, 1], ...absurd))).toMatchObject({ units: 1 });
    expect(deal(listed([5, 200_000], ...absurd))).toBeNull();
  });

  it("asks the others to agree, and the cheap ones to be few", () => {
    expect(deal(listed(30_000, 100_000, 160_000, 240_000, 400_000))).toBeNull();
    expect(deal(listed([30_000, 9, 9], ...others))).toBeNull();
    // One stack of nine is one auction.
    expect(deal(listed([30_000, 9, 1], ...others))).toMatchObject({ units: 9 });
  });

  it("lets the days there are speak against it, never for it", () => {
    const levels = listed(30_000, ...others);
    expect(deal(levels, { usual: usually(35_000, 2) })).toBeNull();
    expect(deal(levels, { usual: usually(900_000, 2) })).toMatchObject({ kind: "rest", worth: 100_000 });
    // Listed for most of the last day already, and nobody took it.
    expect(deal(levels, { usual: usually(100_000, 3, 30_000) })).toBeNull();
  });
});

describe("below what a vendor pays", () => {
  it("counts everything a vendor pays clearly more for, without a cut or any history", () => {
    expect(deal(listed([100, 3], [350, 10], [396, 50], 900), { vendorPays: 400 })).toEqual({
      kind: "vendor",
      from: 100,
      upTo: 350,
      units: 13,
      auctions: 2,
      cost: 3_800,
      worth: 400,
      gain: 1_400,
      off: 26.9,
    });
  });

  it("ignores listings a copper under the vendor's price", () => {
    expect(deal(listed([7_499, 40, 40]), { vendorPays: 7_500 })).toBeNull();
    expect(deal(listed([10, 2]), { vendorPays: 40 })).toBeNull();
  });

  it("gives way when selling to people gains more", () => {
    const levels = listed([300, 100], [1_000, 5], 1_010, 1_020, 1_030);
    expect(deal(levels, { vendorPays: 400 })).toMatchObject({ kind: "rest", worth: 1_000, gain: 65_000 });
    expect(deal(levels, { vendorPays: 990 })).toMatchObject({ kind: "vendor", worth: 990, gain: 69_000 });
  });
});

it("works out a resale after the auction house cut", () => {
  expect(gainAfterCut(2, 100, 150)).toBe(40);
});
