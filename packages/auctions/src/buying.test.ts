import { describe, expect, it } from "vitest";
import { costOfBuying } from "./buying.js";

describe("what buying many costs", () => {
  const levels = [
    { unitPrice: 10, quantity: 1 },
    { unitPrice: 50, quantity: 30 },
    { unitPrice: 60, quantity: 100 },
  ];

  it("walks up the listings", () => {
    expect(costOfBuying(levels, 1)).toEqual({ units: 1, total: 10, dearest: 10 });
    expect(costOfBuying(levels, 20)).toEqual({ units: 20, total: 10 + 19 * 50, dearest: 50 });
    expect(costOfBuying(levels, 131)).toEqual({ units: 131, total: 10 + 1500 + 6000, dearest: 60 });
  });

  it("gives nothing when that many are not listed", () => {
    expect(costOfBuying(levels, 132)).toBeNull();
    expect(costOfBuying([], 1)).toBeNull();
    expect(costOfBuying(levels, 0)).toBeNull();
  });
});
