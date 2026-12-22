import { describe, expect, it } from "vitest";
import { formatMoney, toCoins } from "./money.js";

describe("money", () => {
  it("splits copper into gold, silver and copper", () => {
    expect(toCoins(123_456)).toEqual({ gold: 12, silver: 34, copper: 56 });
    expect(formatMoney(123_456)).toBe("12g 34s 56c");
    expect(formatMoney(304)).toBe("3s 4c");
    expect(formatMoney(7)).toBe("7c");
    expect(formatMoney(0)).toBe("0c");
    expect(formatMoney(10_000)).toBe("1g 0s 0c");
    expect(formatMoney(21_474_836_47)).toBe("214,748g 36s 47c");
  });

  it("refuses non-integer or negative amounts", () => {
    expect(() => toCoins(1.5)).toThrow(RangeError);
    expect(() => toCoins(-1)).toThrow(RangeError);
  });
});
