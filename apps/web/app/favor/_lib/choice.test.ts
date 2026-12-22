import { describe, expect, it } from "vitest";
import { PLAN_LIMITS } from "@wow/favor/data";
import { choiceQuery, parseChoice, type Choice } from "./choice";

const nothing: Choice = { rewards: [], favor: null, held: 0, firstCrates: false, level: 60, owned: [] };

describe("the choice in the URL", () => {
  it("survives a round trip", () => {
    const choice: Choice = {
      rewards: [{ itemId: 251366, quantity: 1 }, { itemId: 250381, quantity: 2 }],
      favor: null,
      held: 40,
      firstCrates: true,
      level: 35,
      owned: [{ itemId: 248703, quantity: 3 }],
    };
    const query = choiceQuery(choice, "us-normal-alliance");
    expect(query).toBe("?m=us-normal-alliance&r=251366,250381x2&have=40&new=1&lvl=35&own=248703x3");
    expect(parseChoice(Object.fromEntries(new URLSearchParams(query)))).toEqual(choice);
    expect(choiceQuery({ ...nothing, favor: 120 }, undefined)).toBe("?f=120");
    expect(choiceQuery(nothing, undefined)).toBe("");
  });

  it("drops what makes no sense", () => {
    expect(parseChoice({})).toEqual(nothing);
    expect(parseChoice({ r: "abc,-1,0,1x0,7x2,<b>", f: "-5", have: "1e9", lvl: "999", own: "x3", new: "yes" })).toEqual({
      ...nothing,
      rewards: [{ itemId: 7, quantity: 2 }],
    });
    expect(parseChoice({ lvl: "3" }).level).toBe(10);
    expect(parseChoice({ r: "7x500" }).rewards).toEqual([{ itemId: 7, quantity: 99 }]);
    const many = Array.from({ length: 500 }, (_, i) => i + 1).join(",");
    expect(parseChoice({ r: many }).rewards).toHaveLength(PLAN_LIMITS.rewards);
    expect(parseChoice({ own: many }).owned).toHaveLength(PLAN_LIMITS.owned);
  });

  it("reads the repeated parameters a plain form sends", () => {
    expect(parseChoice({ r: ["1", "2"] }).rewards.map((r) => r.itemId)).toEqual([1, 2]);
  });
});
