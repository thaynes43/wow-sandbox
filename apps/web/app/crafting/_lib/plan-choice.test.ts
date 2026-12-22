import { describe, expect, it } from "vitest";
import { MODES, BATCHES } from "@wow/crafting";
import { AMOUNTS, parsePlanChoice, planQuery, WAYS, type PlanChoice } from "./plan-choice";
import { readProfessions } from "./professions-form";

const parse = (query: string) => {
  const params: Record<string, string[]> = {};
  for (const [k, v] of new URLSearchParams(query)) (params[k] ??= []).push(v);
  return parsePlanChoice(Object.fromEntries(Object.entries(params).map(([k, v]) => [k, v.length > 1 ? v : v[0]])));
};
const nothing: PlanChoice = { way: null, crafts: 5, without: [] };

describe("the recommendations' choice in the URL", () => {
  it("survives a round trip", () => {
    for (const choice of [nothing, { way: "farm-some", crafts: 20, without: ["Loot"] }, { way: "buy-all", crafts: 1, without: ["Mining", "Loot"] }] as PlanChoice[]) expect(parse(planQuery(choice, "us-normal-horde"))).toEqual(choice);
    expect(planQuery(nothing, undefined)).toBe("");
    expect(planQuery({ way: "farm-all", crafts: 1, without: ["Loot"] }, "us-normal-horde")).toBe("?m=us-normal-horde&way=farm-all&n=1&not=Loot");
  });

  it("drops what makes no sense", () => {
    expect(parse("way=steal&n=7&not=Poisons")).toEqual(nothing);
    expect(parsePlanChoice({ way: ["farm-all"], n: ["1"] })).toEqual(nothing);
  });

  it("offers what the calculation knows", () => {
    expect(WAYS.map((w) => w.replace("-", "_"))).toEqual([...MODES]);
    expect(AMOUNTS).toEqual(BATCHES);
  });
});

describe("the professions form", () => {
  const form = (fields: Record<string, string>) => {
    const data = new FormData();
    for (const [name, value] of Object.entries(fields)) data.set(name, value);
    return readProfessions(data);
  };

  it("reads two primary professions and the secondary ones that are filled in", () => {
    expect(form({ first: "Tailoring", firstSkill: "245", second: "", secondSkill: "", "skill-Cooking": "150", "skill-First Aid": "", "skill-Fishing": " " })).toEqual([
      { profession: "Tailoring", skill: 245 },
      { profession: "Cooking", skill: 150 },
    ]);
    expect(form({})).toEqual([]);
  });

  it("takes a profession without a skill as a beginner's, and leaves nonsense for the check to refuse", () => {
    expect(form({ first: "Mining", firstSkill: "" })).toEqual([{ profession: "Mining", skill: 1 }]);
    expect(form({ first: "Mining", firstSkill: "12.5" })[0]!.skill).toBe(12.5);
    expect(form({ first: "Mining", firstSkill: "abc" })[0]!.skill).toBeNaN();
    expect(form({ first: "Poisons", firstSkill: "1" })[0]!.profession).toBe("Poisons");
  });
});
