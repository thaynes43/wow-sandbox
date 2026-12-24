import { describe, expect, it } from "vitest";
import { itemsQuery, parseItemsView } from "./view";

describe("the items a URL asks for", () => {
  it("come back as they went in", () => {
    const query = "?c=an-id&place=account_bank&q=of%20the%20Eagle&slot=main_hand&cat=4.2&page=3";
    const params = Object.fromEntries(new URLSearchParams(query));
    const view = parseItemsView(params);
    expect(view).toEqual({ place: "account_bank", q: "of the Eagle", slot: "main_hand", category: { classId: 4, subclassId: 2 }, page: 3 });
    expect(itemsQuery(view, params.c)).toBe(query);
  });

  it("are all of them for the plain page, and whatever makes no sense is dropped", () => {
    const plain = { place: null, q: "", slot: null, category: null, page: 1 };
    expect(parseItemsView({})).toEqual(plain);
    expect(parseItemsView({ place: "vault", slot: ["head", "feet"], cat: "x", page: "-2" })).toEqual(plain);
    expect(parseItemsView({ place: "toString", slot: "constructor" })).toEqual(plain);
    expect(itemsQuery(plain)).toBe("");
  });
});
