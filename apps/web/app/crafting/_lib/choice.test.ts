import { describe, expect, it } from "vitest";
import { PROFESSIONS } from "@wow/crafting/types";
import { choiceQuery, parseChoice, professionSlug, type Choice } from "./choice";

const nothing: Choice = { profession: null, skill: 300, sort: "margin", ownOnly: false, page: 1 };
const parse = (query: string) => parseChoice(Object.fromEntries(new URLSearchParams(query)));

describe("the choice in the URL", () => {
  it("survives a round trip", () => {
    const choice: Choice = { profession: "First Aid", skill: 210, sort: "percent", ownOnly: true, page: 3 };
    const query = choiceQuery(choice, "us-normal-horde");
    expect(query).toBe("?m=us-normal-horde&p=first-aid&skill=210&sort=percent&own=1&page=3");
    expect(parse(query)).toEqual(choice);
    expect(choiceQuery(nothing, undefined)).toBe("");
    for (const profession of PROFESSIONS) expect(parse(`p=${professionSlug(profession)}`).profession).toBe(profession);
  });

  it("drops what makes no sense", () => {
    expect(parse("")).toEqual(nothing);
    expect(parse("p=poisons&skill=abc&sort=price&own=yes&page=-2")).toEqual(nothing);
    expect(parse("skill=9999").skill).toBe(300);
    expect(parse("skill=0&page=0")).toMatchObject({ skill: 1, page: 1 });
    expect(parseChoice({ p: ["tailoring", "mining"], sort: ["name"] })).toEqual(nothing);
  });
});
