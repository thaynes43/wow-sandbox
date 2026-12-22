import { describe, expect, it } from "vitest";
import { formatMoney, moneyInput, parseMoney, toCoins } from "./money.js";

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

  it("reads what a player types, a bare number as gold", () => {
    const read = Object.entries({ "5g": 50_000, "5": 50_000, "2.5g": 25_000, "1g 50s": 15_000, "1G50S20C": 15_020, "80s": 8_000, "12c": 12, "0": 0, "1,200g": 12_000_000, "5 gold": 50_000, "1 Gold 50 Silver": 15_000 });
    for (const [text, copper] of read) expect(parseMoney(text), text).toBe(copper);
    for (const text of ["", "  ", "g", "abc", "5x", "-5", "5s 1g", "1.2.3", "9999999999999g"]) expect(parseMoney(text), text).toBeNull();
  });

  it("writes amounts it can read back", () => {
    for (const copper of [0, 1, 99, 100, 15_000, 50_000, 123_456]) expect(parseMoney(moneyInput(copper)), String(copper)).toBe(copper);
    expect(moneyInput(50_000)).toBe("5g");
  });
});
