import { describe, expect, it } from "vitest";
import { checkGroups } from "./groups.js";

describe("checkGroups", () => {
  it("admits only an array of strings containing the exact group", () => {
    expect(checkGroups({ groups: ["a", "wowforever"] }, "wowforever")).toEqual({ ok: true });
    expect(checkGroups({ groups: ["WowForever"] }, "wowforever")).toEqual({ ok: false, reason: "not_in_group" });
    expect(checkGroups({ groups: [] }, "wowforever")).toEqual({ ok: false, reason: "not_in_group" });
  });

  it("refuses a missing claim", () => {
    expect(checkGroups({}, "wowforever")).toEqual({ ok: false, reason: "groups_missing" });
    expect(checkGroups({ groups: null }, "wowforever")).toEqual({ ok: false, reason: "groups_missing" });
    expect(checkGroups(undefined, "wowforever")).toEqual({ ok: false, reason: "groups_missing" });
  });

  it("refuses a malformed claim", () => {
    for (const groups of ["wowforever", { wowforever: true }, ["wowforever", 1], 42]) {
      expect(checkGroups({ groups }, "wowforever")).toEqual({ ok: false, reason: "groups_malformed" });
    }
  });

  it("refuses everyone when no group is configured", () => {
    expect(checkGroups({ groups: [""] }, "")).toEqual({ ok: false, reason: "group_not_configured" });
    expect(checkGroups({ groups: ["x"] }, "   ")).toEqual({ ok: false, reason: "group_not_configured" });
  });
});
